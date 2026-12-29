package controller

// Personal namespaces of a deleted account. A personal namespace carries
// its owner's account id; once the account is deleted, a later account of
// the same username resolves to the same namespace name under another id
// and is refused there. The api-server cannot delete namespaces, so it
// leaves a marker Secret naming the deleted id and the janitor reclaims
// that owner's namespaces — whatever their cleanup policy: Retain keeps a
// namespace for its owner, and there is none any more.
//
// The markers are polled, not watched: Secrets are read uncached and the
// operator holds no watch on them, by design.

import (
	"context"
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/wait"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/metrics"
)

func (j *NamespaceJanitor) pollDeletedOwners(ctx context.Context) error {
	period := j.MarkerPoll
	if period <= 0 {
		period = 30 * time.Second
	}
	wait.UntilWithContext(ctx, func(ctx context.Context) {
		if err := j.sweepDeletedOwners(ctx); err != nil {
			logf.FromContext(ctx).Error(err, "sweeping deleted-user markers")
		}
	}, period)
	return nil
}

// sweepDeletedOwners handles every marker once. A marker is removed as
// soon as its owner's namespaces are settled — deleted, or kept for good
// because something lives in them; it only stays while that cannot be
// told yet (an error, content still terminating), for the next pass.
func (j *NamespaceJanitor) sweepDeletedOwners(ctx context.Context) error {
	markers := &corev1.SecretList{}
	if err := j.List(ctx, markers, client.InNamespace(j.MarkerNamespace),
		client.HasLabels{waasv1alpha2.LabelDeletedOwner}); err != nil {
		return fmt.Errorf("listing deleted-user markers: %w", err)
	}
	log := logf.FromContext(ctx)
	for i := range markers.Items {
		marker := &markers.Items[i]
		owner := marker.Labels[waasv1alpha2.LabelDeletedOwner]
		settled, err := j.reclaimDeletedOwner(ctx, owner)
		if err != nil {
			log.Error(err, "reclaiming the namespaces of a deleted user", "owner", owner)
			continue
		}
		if !settled {
			continue
		}
		if err := j.Delete(ctx, marker); err != nil && !apierrors.IsNotFound(err) {
			log.Error(err, "removing a deleted-user marker", "marker", marker.Name)
		}
	}
	return nil
}

// reclaimDeletedOwner deletes the empty namespaces the operator created
// for owner: those carrying its id in the owner label. That label follows
// a name rule (the owner's personal name, or that name plus a "-suffix"),
// stamped for the workspace that created the namespace: one an admin
// meant to share but whose name has that shape, first used by this owner,
// is a candidate too, once empty. settled is false while a namespace
// still drains or changed under the deletion. Kept namespaces are reported
// once, when everything is settled, not on every pass spent waiting.
func (j *NamespaceJanitor) reclaimDeletedOwner(ctx context.Context, owner string) (settled bool, err error) {
	if owner == "" {
		return true, nil
	}
	namespaces := &corev1.NamespaceList{}
	if err := j.List(ctx, namespaces, client.MatchingLabels{labelManagedBy: managerName, labelOwner: owner}); err != nil {
		return false, fmt.Errorf("listing namespaces: %w", err)
	}
	log := logf.FromContext(ctx)
	settled = true
	var kept []*corev1.Namespace
	for i := range namespaces.Items {
		ns := &namespaces.Items[i]
		if !ns.DeletionTimestamp.IsZero() {
			continue
		}
		state, err := j.occupancy(ctx, ns.Name, true)
		if err != nil {
			return false, fmt.Errorf("evaluating namespace %s: %w", ns.Name, err)
		}
		switch state {
		case namespaceDraining:
			settled = false
		case namespaceOccupied:
			kept = append(kept, ns)
		case namespaceEmpty:
			// Preconditions: never delete a namespace recreated or changed
			// (relabelled to another owner) since it was listed.
			err := j.Delete(ctx, ns, client.Preconditions{UID: &ns.UID, ResourceVersion: &ns.ResourceVersion})
			if apierrors.IsNotFound(err) {
				continue
			}
			if apierrors.IsConflict(err) {
				settled = false // the next pass re-evaluates it
				continue
			}
			if err != nil {
				return false, fmt.Errorf("deleting namespace %s: %w", ns.Name, err)
			}
			metrics.NamespaceReclaims.Inc()
			log.Info("reclaimed the empty namespace of a deleted user", "namespace", ns.Name, "owner", owner)
			j.event(ns, "NamespaceReclaimed",
				fmt.Sprintf("namespace %q is empty and its owner %s was deleted; deleting it", ns.Name, owner))
		}
	}
	if settled {
		for _, ns := range kept {
			log.Info("namespace of a deleted user is not empty; keeping it", "namespace", ns.Name, "owner", owner)
			j.event(ns, "DeletedOwnerNamespaceKept",
				fmt.Sprintf("namespace %q belonged to the deleted user %s but is not empty; it is kept and must be removed by hand", ns.Name, owner))
		}
	}
	return settled, nil
}

func (j *NamespaceJanitor) event(ns *corev1.Namespace, reason, message string) {
	if j.Recorder != nil {
		j.Recorder.Event(ns, corev1.EventTypeNormal, reason, message)
	}
}
