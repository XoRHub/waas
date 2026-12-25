package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/watch"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/catalog"

	"github.com/xorhub/waas/api-server/internal/repository"
)

const (
	// catalogDefaultKey is the ConfigMap key read when
	// from.configMapKeyRef.key is empty. Secrets get NO default: no
	// naming convention is assumed for a Secret.
	catalogDefaultKey = "catalog.yaml"
	// catalogTokenKey is the key of the bearer-token Secret named by
	// spec.catalog.auth.bearerToken.secretRef.
	catalogTokenKey = "token"
	// catalogFetchTimeout bounds one live manifest GET.
	catalogFetchTimeout = 10 * time.Second
	// catalogForceSyncTimeout bounds the WHOLE admin force-sync — the
	// wait behind another image's in-flight sync plus its own
	// fetch/replace/status-patch — because it runs inside a user-facing
	// HTTP request the server never times out (WriteTimeout stays 0 for
	// SSE). One worst-case fetch plus headroom, deliberately less than
	// two full fetches: when a force-sync queues behind a worst-case
	// fetch AND its own fetch is as slow, a clean 503 the admin can
	// retry beats a 20s+ hang.
	catalogForceSyncTimeout = 15 * time.Second
	// kasmRegistryDefaultURL is the public Kasm workspace registry
	// listing, read when from.registryAPI.url is empty.
	kasmRegistryDefaultURL = "https://registry.kasmweb.com/1.1/list.json"
	// linuxserverRegistryDefaultURL is the public linuxserver.io images
	// API, with the per-image config (ports, env) the adapter needs.
	linuxserverRegistryDefaultURL = "https://api.linuxserver.io/api/v1/images?include_config=true"
	// catalogMaxBytes caps a live response, manifest or registry listing
	// alike: it is a remote party's body of arbitrary size, held in
	// memory whole. Real ones are tens to hundreds of KB (the Kasm
	// listing ~130 KB, the linuxserver one ~420 KB and growing).
	catalogMaxBytes = 8 << 20

	catalogSourceFetched = "Fetched"
	catalogSourceStatic  = "Static"
)

// CatalogSyncWorker periodically syncs every registry-mode
// WorkspaceImage's published catalog manifest (spec.catalog) into the
// catalog_entries table — display metadata (os/app/version/icon) for
// the portal picker, and NOTHING else: enforcement (FindImage/
// ImageAllowed) never reads it, and a sync can never block or delay
// workspace creation.
//
// The split with the operator is by data ownership: only the
// api-server has both database and k8s access, so IT owns the sync —
// same rule as IdleSweeper/SessionSweeper. This worker replaces the
// operator's former workspaceimage_catalog reconciler; status.catalog
// keeps only source/lastSyncTime/lastSyncError (small, useful for
// `kubectl get workspaceimage`) — the discovered entries themselves
// live in Postgres now (catalog_entries), never in etcd.
//
// Failure doctrine is fail-soft and stale-but-served, unchanged from
// the former reconciler: any fetch/read/parse/auth problem only
// updates status.catalog.lastSyncError and never clears
// already-published catalog_entries rows — see syncOne.
type CatalogSyncWorker struct {
	kube      client.Client
	namespace string
	catalog   repository.CatalogRepository
	interval  time.Duration
	// syncSem serializes syncs (capacity-1 semaphore): the admin
	// force-sync (SyncNow) must never interleave its
	// fetch/ReplaceEntries/status-patch with the ticker's pass over the
	// same image. A channel rather than sync.Mutex so the force-sync can
	// stop waiting when its deadline expires instead of hanging its HTTP
	// request behind an unrelated image's fetch.
	syncSem chan struct{}
	// HTTPClient serves the live fetches; nil uses a default client
	// with catalogFetchTimeout (injectable for tests).
	HTTPClient *http.Client

	// lastSource remembers, per image, the catalog source last handed to
	// syncOne by ANY path (ticker, force-sync, upsert, watch). It is the
	// watch discriminant: an event only queues a fetch when the source it
	// carries differs — so status patches, ADDED re-deliveries after a
	// watch (re)start, and display-field edits are all no-ops. The source
	// itself (not metadata.generation) is compared because the settled
	// rule is to refetch only when spec.catalog moves, and source
	// equality behaves identically under the real API server and the
	// fake client used in dev/tests.
	sourceMu   sync.Mutex
	lastSource map[string]*waasv1alpha2.ImageCatalogSpec

	// pending coalesces watch-driven sync requests by image name for
	// RunEventSync, so the watch goroutine (shared with the SSE
	// notifications) never waits on the sync semaphore. The set is bounded
	// by the number of live images: a burst (kubectl apply -f dir/,
	// ArgoCD resync, watch re-list) collapses to one entry per image,
	// which is why no drop path is needed.
	pendingMu sync.Mutex
	pending   map[string]struct{}
	wake      chan struct{}
}

// catalogSyncEligible reports whether img has a catalog source to sync
// (registry mode + spec.catalog). Single home of the gate shared by the
// ticker, the admin force-sync/upsert paths and the watch handler.
func catalogSyncEligible(img *waasv1alpha2.WorkspaceImage) bool {
	return img.Spec.Registry != "" && img.Spec.Catalog != nil
}

// NewCatalogSyncWorker builds the worker; interval <= 0 disables the
// periodic ticker only — the watch-driven, force-sync and upsert paths
// keep working.
func NewCatalogSyncWorker(kube client.Client, namespace string, catalogRepo repository.CatalogRepository, interval time.Duration) *CatalogSyncWorker {
	return &CatalogSyncWorker{
		kube: kube, namespace: namespace, catalog: catalogRepo, interval: interval,
		syncSem:    make(chan struct{}, 1),
		lastSource: map[string]*waasv1alpha2.ImageCatalogSpec{},
		pending:    map[string]struct{}{},
		wake:       make(chan struct{}, 1),
	}
}

// Run blocks until ctx is done. Unlike IdleSweeper/SessionSweeper, it
// syncs IMMEDIATELY on start and then every interval: with a 6h
// default, waiting for the first tick would make a broken catalog
// source invisible for up to 6 hours right after a deploy.
func (w *CatalogSyncWorker) Run(ctx context.Context) {
	if w.interval <= 0 {
		return
	}
	slog.Info("catalog sync worker started", "interval", w.interval)
	w.syncAll(ctx)
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.syncAll(ctx)
		}
	}
}

// syncAll syncs every eligible WorkspaceImage in its own iteration: a
// registry in trouble (HTTP timeout, missing ConfigMap/Secret) never
// blocks the sync of the others.
func (w *CatalogSyncWorker) syncAll(ctx context.Context) {
	images := &waasv1alpha2.WorkspaceImageList{}
	if err := w.kube.List(ctx, images, client.InNamespace(w.namespace)); err != nil {
		slog.Error("catalog sync: listing workspace images failed", "error", err)
		return
	}
	for i := range images.Items {
		img := &images.Items[i]
		if !catalogSyncEligible(img) {
			continue
		}
		if err := w.syncOne(ctx, img); err != nil {
			slog.Error("catalog sync failed", "workspaceImage", img.Name, "error", err)
		}
	}
}

// SyncNow forces one immediate sync of img, serialized with the
// periodic ticker. Same fail-soft/stale-but-served semantics as the
// ticker path, but the sync error is returned to the caller; works
// even when interval <= 0 disabled Run. Mutates img's status in place
// on success, so the caller can project it without a re-Get. Bounded by
// catalogForceSyncTimeout end to end: giving up the wait behind another
// image's sync returns errSyncBusy (wrapping ctx.Err()); an expiry
// mid-sync surfaces as the underlying fetch/patch error. Either way the
// caller gets an error instead of an open-ended hang.
func (w *CatalogSyncWorker) SyncNow(ctx context.Context, img *waasv1alpha2.WorkspaceImage) error {
	ctx, cancel := context.WithTimeout(ctx, catalogForceSyncTimeout)
	defer cancel()
	return w.syncOne(ctx, img)
}

// errSyncBusy marks a sync that gave up WAITING for the semaphore
// behind another image's in-flight sync. It is the discriminant the
// admin force-sync maps to 503: matching context.DeadlineExceeded
// instead would misfile a hanging catalog source, because a Go
// client-timeout error also satisfies errors.Is(err,
// context.DeadlineExceeded) — a broken source must stay a 502.
var errSyncBusy = errors.New("waiting for an in-progress catalog sync")

// acquireSync takes the sync semaphore, giving up when ctx ends — that
// is the whole reason it is not a sync.Mutex: the force-sync deadline
// must be able to interrupt the wait behind another image's fetch. The
// ticker and event contexts carry no deadline, so those paths block
// exactly as a mutex would.
func (w *CatalogSyncWorker) acquireSync(ctx context.Context) error {
	select {
	case w.syncSem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("%w: %w", errSyncBusy, ctx.Err())
	}
}

func (w *CatalogSyncWorker) releaseSync() { <-w.syncSem }

// syncOne fetches/reads and parses one WorkspaceImage's catalog
// manifest.
//
// On success: catalog_entries is atomically replaced (ReplaceEntries)
// and status.catalog.lastSyncError is cleared.
//
// On failure (fetch, parse, or Secret/ConfigMap read): catalog_entries
// is left COMPLETELY untouched — stale-but-served, the whole point of
// this doctrine — and only status.catalog.lastSyncError is patched,
// then the sync error is returned (logged by syncAll, surfaced as a
// problem response by the admin force-sync).
func (w *CatalogSyncWorker) syncOne(ctx context.Context, img *waasv1alpha2.WorkspaceImage) error {
	if err := w.acquireSync(ctx); err != nil {
		return err
	}
	defer w.releaseSync()
	return w.syncLocked(ctx, img)
}

// syncIfSourceChanged is the watch path's entry point: it evaluates the
// source discriminant while ALREADY HOLDING the sync semaphore, so a
// concurrent sync of the same image (the startup syncAll, the
// synchronous upsert sync) cannot slip between the check and the fetch
// and leave both paths fetching the same manifest. The ticker and the
// manual force-sync deliberately do NOT go through this gate: they must
// refetch a source that never moved.
func (w *CatalogSyncWorker) syncIfSourceChanged(ctx context.Context, img *waasv1alpha2.WorkspaceImage) error {
	if err := w.acquireSync(ctx); err != nil {
		return err
	}
	defer w.releaseSync()
	if !catalogSyncEligible(img) || !w.sourceChanged(img) {
		return nil
	}
	return w.syncLocked(ctx, img)
}

// syncLocked is syncOne's body; the caller holds the sync semaphore.
func (w *CatalogSyncWorker) syncLocked(ctx context.Context, img *waasv1alpha2.WorkspaceImage) error {
	// Record the attempted source first, success and failure alike: the
	// status patches below emit MODIFIED watch events, and this record is
	// what keeps OnImageEvent from turning a failed fetch into a hot
	// retry loop — retries stay on the ticker (fail-soft doctrine).
	w.recordSource(img)

	entries, source, syncErr := w.fetchAndParse(ctx, img)

	orig := img.DeepCopy()
	if img.Status.Catalog == nil {
		img.Status.Catalog = &waasv1alpha2.ImageCatalogStatus{}
	}
	if syncErr != nil {
		img.Status.Catalog.LastSyncError = syncErr.Error()
		if err := w.kube.Status().Patch(ctx, img, client.MergeFrom(orig)); err != nil {
			return fmt.Errorf("patching catalog status of %s: %w", img.Name, err)
		}
		return fmt.Errorf("syncing catalog of %s: %w", img.Name, syncErr)
	}

	now := time.Now()
	repoEntries := make([]repository.CatalogEntry, 0, len(entries))
	seen := map[string]bool{}
	for _, e := range entries {
		repoEntries = append(repoEntries, catalogRows(e, now, seen)...)
	}
	if err := w.catalog.ReplaceEntries(ctx, img.Name, repoEntries); err != nil {
		return fmt.Errorf("replacing catalog entries of %s: %w", img.Name, err)
	}

	img.Status.Catalog.Source = source
	img.Status.Catalog.LastSyncTime = &metav1.Time{Time: now}
	img.Status.Catalog.LastSyncError = ""
	if err := w.kube.Status().Patch(ctx, img, client.MergeFrom(orig)); err != nil {
		return fmt.Errorf("patching catalog status of %s: %w", img.Name, err)
	}
	return nil
}

// maxVersionsPerEntry bounds the rows one manifest entry expands to:
// every version row copies the entry's hints (recommended, description,
// and KasmVNC defaults up to 64 KB on the default row), so an unbounded
// `versions` list would let a hostile manifest multiply them at will.
const maxVersionsPerEntry = 64

// catalogRows flattens one manifest entry into its catalog_entries
// rows. An entry without `versions` is a single row with an empty
// DefaultImage (never grouped by the UI). An entry with `versions` is
// one row per version, all carrying the entry's image as DefaultImage
// (the group identity): each inherits the entry's display/hint fields
// and carries its own image, version, channel, `waas` range,
// deprecation, release date and (when it lists any valid one)
// architectures. KasmVNC describes the default image only, so the other
// versions do not inherit it.
//
// The manifest is untrusted and the producer's CI, not this parser,
// owns its consistency — so nothing here is an error: a version without
// an image is skipped, an image already in seen (shared by every entry
// of one sync, so first wins file-wide) is dropped, only the first
// maxVersionsPerEntry versions are kept, and an entry whose default
// image is missing from `versions` gets that default row added from the
// entry itself. An entry with versions but no image is not groupable:
// its rows carry an empty DefaultImage.
func catalogRows(e catalog.Entry, now time.Time, seen map[string]bool) []repository.CatalogEntry {
	base := repository.CatalogEntry{
		Image:         e.Image,
		OS:            normalizeOS(e.OS),
		App:           e.App,
		Version:       e.Version,
		Icon:          e.Icon,
		DisplayName:   e.DisplayName,
		Description:   normalizeDescription(e.Description),
		Profile:       normalizeProfile(e.Profile),
		Recommended:   marshalHint(e.Recommended),
		KasmVNC:       marshalHint(normalizeKasmVNC(e.KasmVNC)),
		Architectures: normalizeArchitectures(e.Architectures),
		SyncedAt:      now,
	}
	if len(e.Versions) == 0 {
		if seen[e.Image] {
			return nil
		}
		seen[e.Image] = true
		return []repository.CatalogEntry{base}
	}
	base.DefaultImage = e.Image

	const maxWaasRange, maxReleasedAt = 128, 32
	var rows []repository.CatalogEntry
	for _, v := range e.Versions {
		if len(rows) == maxVersionsPerEntry {
			break
		}
		if v.Image == "" || seen[v.Image] {
			continue
		}
		seen[v.Image] = true
		row := base
		row.Image, row.Version = v.Image, v.Version
		if row.Version == "" {
			row.Version = v.Image
		}
		if v.Image != e.Image {
			row.KasmVNC = nil
		}
		if archs := normalizeArchitectures(v.Architectures); len(archs) > 0 {
			row.Architectures = archs
		}
		row.Channel = normalizeChannel(v.Channel)
		row.WaasRange = capText(v.Waas, maxWaasRange)
		row.Deprecated = v.Deprecated
		row.ReleasedAt = capText(v.ReleasedAt, maxReleasedAt)
		rows = append(rows, row)
	}
	if e.Image != "" && !seen[e.Image] {
		seen[e.Image] = true
		base.Channel = catalog.ChannelStable
		rows = append(rows, base)
	}
	return rows
}

// normalizeChannel keeps "edge" and degrades everything else (empty,
// typo'd, hostile) to "stable" — same untrusted-manifest guard as
// normalizeOS, with stable as the documented meaning of an empty value.
func normalizeChannel(channel string) string {
	if channel != catalog.ChannelEdge {
		return catalog.ChannelStable
	}
	return channel
}

// ---------------------------------------------------- watch-driven sync

// OnImageEvent is the WorkspaceImage watch observer (wired to the one
// shared watch in main.go). It runs on the watch goroutine that also
// feeds the SSE notifications, so it must never block: it only updates
// the source tracking and hands eligible work to RunEventSync through
// the coalescing pending set.
func (w *CatalogSyncWorker) OnImageEvent(evType watch.EventType, obj client.Object) {
	img, ok := obj.(*waasv1alpha2.WorkspaceImage)
	if !ok {
		return
	}
	switch {
	case evType == watch.Deleted:
		// Purge so a deleted-then-recreated image resyncs, and so the
		// tracking map cannot outgrow the live image set.
		w.forgetSource(img.Name)
	case !catalogSyncEligible(img):
		// Removing the source forgets it too: re-adding the same source
		// later must resync.
		w.forgetSource(img.Name)
	case w.sourceChanged(img):
		w.enqueue(img.Name)
	}
}

// RunEventSync consumes watch-driven sync requests until ctx ends. It
// is deliberately independent of Run: manifest-applied images must keep
// syncing when interval <= 0 disables the ticker, the same contract the
// manual force-sync already honors.
func (w *CatalogSyncWorker) RunEventSync(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		}
		for _, name := range w.drainPending() {
			w.syncPending(ctx, name)
		}
	}
}

// syncPending re-reads the image at consume time — the event that
// queued the name may be stale, or the image may be gone — and hands it
// to the gated sync path, which re-evaluates the discriminant under the
// sync semaphore (the queued event may already have been covered by the
// startup syncAll or the synchronous upsert sync).
func (w *CatalogSyncWorker) syncPending(ctx context.Context, name string) {
	img := &waasv1alpha2.WorkspaceImage{}
	if err := w.kube.Get(ctx, types.NamespacedName{Namespace: w.namespace, Name: name}, img); err != nil {
		if !apierrors.IsNotFound(err) {
			slog.Error("catalog sync: reading workspace image failed", "workspaceImage", name, "error", err)
		}
		return
	}
	if err := w.syncIfSourceChanged(ctx, img); err != nil {
		slog.Error("catalog sync failed", "workspaceImage", name, "error", err)
	}
}

// enqueue never blocks: redundant requests coalesce into set
// membership, and the wake channel only needs capacity 1 to guarantee
// the consumer runs after the last enqueue.
func (w *CatalogSyncWorker) enqueue(name string) {
	w.pendingMu.Lock()
	w.pending[name] = struct{}{}
	w.pendingMu.Unlock()
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *CatalogSyncWorker) drainPending() []string {
	w.pendingMu.Lock()
	defer w.pendingMu.Unlock()
	names := make([]string, 0, len(w.pending))
	for name := range w.pending {
		names = append(names, name)
	}
	clear(w.pending)
	return names
}

func (w *CatalogSyncWorker) recordSource(img *waasv1alpha2.WorkspaceImage) {
	w.sourceMu.Lock()
	defer w.sourceMu.Unlock()
	w.lastSource[img.Name] = img.Spec.Catalog.DeepCopy()
}

func (w *CatalogSyncWorker) forgetSource(name string) {
	w.sourceMu.Lock()
	defer w.sourceMu.Unlock()
	delete(w.lastSource, name)
}

// sourceChanged reports whether img's catalog source differs from the
// last one any sync path attempted in this process (an unseen image
// counts as changed).
func (w *CatalogSyncWorker) sourceChanged(img *waasv1alpha2.WorkspaceImage) bool {
	w.sourceMu.Lock()
	defer w.sourceMu.Unlock()
	last, ok := w.lastSource[img.Name]
	return !ok || !reflect.DeepEqual(last, img.Spec.Catalog)
}

// marshalHint serializes a parsed hint block (recommended, kasmvnc) for
// its JSON column; nil (absent in the manifest) stays nil rather than
// "null" so the repository can tell "no hint" from "an empty one".
func marshalHint[T any](h *T) json.RawMessage {
	if h == nil {
		return nil
	}
	b, err := json.Marshal(h)
	if err != nil {
		return nil
	}
	return b
}

// normalizeKasmVNC drops the whole hint when its defaults file exceeds
// a bound no real kasmvnc_defaults.yaml approaches (~4 KB observed) —
// same anti-abuse guard as normalizeDescription, sized so a hostile
// manifest cannot push arbitrary text into every catalog response —
// and caps the version string, shown verbatim in the template editor.
func normalizeKasmVNC(k *catalog.KasmVNCInfo) *catalog.KasmVNCInfo {
	const maxDefaults, maxVersion = 64 << 10, 64
	if k == nil || len(k.Defaults) > maxDefaults {
		return nil
	}
	out := *k
	out.Version = capText(k.Version, maxVersion)
	return &out
}

// normalizeOS degrades an unrecognized os value to "" (treated as
// linux by the frontend) instead of propagating it — the manifest is
// untrusted content, this mirrors the OSType enum guard the former
// operator reconciler applied on the CRD status field.
func normalizeOS(os string) string {
	if os != string(waasv1alpha2.OSLinux) && os != string(waasv1alpha2.OSWindows) {
		return ""
	}
	return os
}

// normalizeProfile degrades an unrecognized profile value to "" (no
// badge shown by the frontend) instead of propagating it — same
// untrusted-manifest guard as normalizeOS, for the same reason: the
// badge would otherwise render a confidently wrong label for a typo'd
// or malicious value.
func normalizeProfile(profile string) string {
	if profile != catalog.ProfileHardened && profile != catalog.ProfileNormal {
		return ""
	}
	return profile
}

// normalizeDescription trims and hard-caps the free-text description —
// same untrusted-manifest guard as its siblings, sized for a few
// sentences of prose: the cap only exists so a hostile or malformed
// manifest cannot push arbitrary amounts of text into the database and
// every API response, it must never clip a legitimate description
// (unlike the producer's former 80-char displayName shortening).
func normalizeDescription(desc string) string {
	return capText(desc, 2048)
}

// capText trims s and hard-caps it at maxLen bytes, keeping the cut
// valid UTF-8 when it lands mid-rune.
func capText(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if len(s) > maxLen {
		s = strings.ToValidUTF8(s[:maxLen], "")
	}
	return s
}

// normalizeArchitectures drops any value that is not a known
// architecture instead of propagating it — same untrusted-manifest
// guard as normalizeOS/normalizeProfile: a typo'd arch would otherwise
// end up prefilled into a template's nodeSelector. Nothing valid left
// = nil (unknown, no hint).
func normalizeArchitectures(archs []string) []string {
	var out []string
	for _, a := range archs {
		if (a == "amd64" || a == "arm64") && !slices.Contains(out, a) {
			out = append(out, a)
		}
	}
	return out
}

// fetchAndParse loads and parses the manifest from the configured
// source and returns the parsed entries with their
// status.catalog.source label. Exactly one From variant is set
// (CEL-enforced at admission). A registryAPI source has no manifest to
// parse: its listing is converted straight to the same entries.
func (w *CatalogSyncWorker) fetchAndParse(ctx context.Context, img *waasv1alpha2.WorkspaceImage) ([]catalog.Entry, string, error) {
	from := img.Spec.Catalog.From
	var (
		raw    []byte
		source string
		err    error
	)
	switch {
	case from.URL != "":
		raw, err = w.fetch(ctx, img)
		source = catalogSourceFetched
	case from.ConfigMapKeyRef != nil:
		raw, err = w.readConfigMapKey(ctx, img.Namespace, from.ConfigMapKeyRef)
		source = catalogSourceStatic
	case from.SecretKeyRef != nil:
		raw, err = w.readSecretKey(ctx, img.Namespace, from.SecretKeyRef)
		source = catalogSourceStatic
	case from.RegistryAPI != nil:
		file, err := w.fetchRegistryAPI(ctx, from.RegistryAPI)
		if err != nil {
			return nil, "", err
		}
		return file.Images, catalogSourceFetched, nil
	default:
		// Unreachable past admission; grandfathered bad data is a sync
		// failure like any other, never a crash.
		err = fmt.Errorf("spec.catalog.from has no source set")
	}
	if err != nil {
		return nil, "", err
	}
	file, err := catalog.Parse(raw)
	if err != nil {
		return nil, "", err
	}
	return file.Images, source, nil
}

// fetch GETs the live manifest, with the optional bearer token read
// from the platform workspace namespace (uncached read, like every
// Secret read below).
func (w *CatalogSyncWorker) fetch(ctx context.Context, img *waasv1alpha2.WorkspaceImage) ([]byte, error) {
	bearer := ""
	if auth := img.Spec.Catalog.Auth; auth != nil && auth.BearerToken != nil {
		secret := &corev1.Secret{}
		key := types.NamespacedName{Namespace: img.Namespace, Name: auth.BearerToken.SecretRef}
		if err := w.kube.Get(ctx, key, secret); err != nil {
			return nil, fmt.Errorf("reading bearer-token secret %s: %w", key.Name, err)
		}
		token, ok := secret.Data[catalogTokenKey]
		if !ok {
			return nil, fmt.Errorf("bearer-token secret %s has no %q key", key.Name, catalogTokenKey)
		}
		bearer = string(token)
	}
	return w.httpGet(ctx, img.Spec.Catalog.From.URL, bearer)
}

// fetchRegistryAPI GETs a third-party registry listing and converts it
// to the catalog format. The type is an admission-enforced enum; an
// unknown one (grandfathered data, a CRD newer than this binary) is a
// sync failure like any other.
func (w *CatalogSyncWorker) fetchRegistryAPI(ctx context.Context, src *waasv1alpha2.CatalogRegistryAPISource) (*catalog.File, error) {
	var (
		listURL string
		parse   func([]byte, string) (*catalog.File, error)
	)
	switch src.Type {
	case waasv1alpha2.CatalogRegistryAPIKasm:
		listURL = kasmRegistryDefaultURL
		// The closure reads listURL after the src.URL override below.
		parse = func(data []byte, channel string) (*catalog.File, error) {
			return catalog.ParseKasmRegistry(data, channel, listURL)
		}
	case waasv1alpha2.CatalogRegistryAPILinuxserver:
		listURL, parse = linuxserverRegistryDefaultURL, catalog.ParseLinuxserverRegistry
	default:
		return nil, fmt.Errorf("unsupported spec.catalog.from.registryAPI.type %q", src.Type)
	}
	if src.URL != "" {
		listURL = src.URL
	}
	raw, err := w.httpGet(ctx, listURL, "")
	if err != nil {
		return nil, err
	}
	return parse(raw, src.Channel)
}

// httpGet is the one live GET of the worker: shared client and timeout,
// optional bearer token, 200 or a sync failure. A body over
// catalogMaxBytes is rejected instead of read whole.
func (w *CatalogSyncWorker) httpGet(ctx context.Context, url, bearer string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("building catalog request: %w", err)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	httpClient := w.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: catalogFetchTimeout}
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetching catalog: %w", err)
	}
	defer resp.Body.Close() //nolint:errcheck
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetching catalog: HTTP %d from %s", resp.StatusCode, url)
	}
	// One byte past the cap tells "too large" from "exactly at it".
	body, err := io.ReadAll(io.LimitReader(resp.Body, catalogMaxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("reading catalog response: %w", err)
	}
	if len(body) > catalogMaxBytes {
		return nil, fmt.Errorf("fetching catalog: response from %s exceeds %d bytes", url, catalogMaxBytes)
	}
	return body, nil
}

func (w *CatalogSyncWorker) readConfigMapKey(ctx context.Context, namespace string, ref *waasv1alpha2.CatalogConfigMapSource) ([]byte, error) {
	cm := &corev1.ConfigMap{}
	if err := w.kube.Get(ctx, types.NamespacedName{Namespace: namespace, Name: ref.Name}, cm); err != nil {
		return nil, fmt.Errorf("reading catalog configmap %s: %w", ref.Name, err)
	}
	key := ref.Key
	if key == "" {
		key = catalogDefaultKey
	}
	if data, ok := cm.Data[key]; ok {
		return []byte(data), nil
	}
	if data, ok := cm.BinaryData[key]; ok {
		return data, nil
	}
	return nil, fmt.Errorf("catalog configmap %s has no %q key", ref.Name, key)
}

func (w *CatalogSyncWorker) readSecretKey(ctx context.Context, namespace string, ref *waasv1alpha2.CatalogSecretSource) ([]byte, error) {
	secret := &corev1.Secret{}
	if err := w.kube.Get(ctx, types.NamespacedName{Namespace: namespace, Name: ref.Name}, secret); err != nil {
		return nil, fmt.Errorf("reading catalog secret %s: %w", ref.Name, err)
	}
	// No default key for Secrets (the CRD requires one); grandfathered
	// empty keys surface as a plain missing-key sync failure.
	if data, ok := secret.Data[ref.Key]; ok {
		return data, nil
	}
	return nil, fmt.Errorf("catalog secret %s has no %q key", ref.Name, ref.Key)
}
