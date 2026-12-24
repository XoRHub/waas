// Package naming normalizes identity-derived strings (IdP
// usernames, workspace display names) into DNS-1123 labels, and resolves
// the placement namespace pattern. It is the single normalization used by
// the api-server (resolution at creation), the admission webhook
// (enforcement) and the operator (second line): all three MUST agree, so
// none of them may normalize on its own.
//
// Normalization rules (documented contract):
//  1. Unicode NFKD decomposition, combining marks dropped (é → e, ü → u).
//  2. Lowercase.
//  3. Every run of characters outside [a-z0-9] becomes a single "-".
//  4. Leading/trailing "-" are trimmed.
//  5. Empty result falls back to "x".
//  6. Truncated to the requested budget (≤ 63, the DNS-1123 label max),
//     never ending on a "-".
//
// Normalization is lossy ("Zoé" and "zoe" collide): callers that need
// uniqueness append Suffix() of the raw value, or check collisions
// explicitly at creation time. The {user} token takes the second route:
// the api-server refuses an account whose username projects onto an
// existing one (see docs/adr/0007-accepted-portal-gaps.md §4), which is what
// makes the built-in per-user default one namespace per USER and not
// merely one per sanitized username.
package naming

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// MaxLabel is the DNS-1123 label length limit.
const MaxLabel = 63

// Placement pattern placeholders. Every value is sanitized before use;
// see Placeholders() for the documented list (sources, semantics).
const (
	TokenUser         = "{user}"
	TokenWorkspace    = "{workspace}"
	TokenTemplateName = "{templateName}"
	TokenOS           = "{os}"
)

// Sanitize normalizes s into a DNS-1123 label of at most MaxLabel runes.
func Sanitize(s string) string { return SanitizeWithLimit(s, MaxLabel) }

// SanitizeWithLimit normalizes s into a DNS-1123 label of at most limit
// characters (callers reserve room for prefixes/suffixes this way).
func SanitizeWithLimit(s string, limit int) string {
	if out := normalizeLabel(s, limit); out != "" {
		return out
	}
	return "x"
}

// normalizeLabel is SanitizeWithLimit without the "x" fallback: it
// returns "" when nothing of s survives normalization. Callers that must
// TELL an erased value from a value that legitimately reads "x" use this.
func normalizeLabel(s string, limit int) string {
	if limit <= 0 || limit > MaxLabel {
		limit = MaxLabel
	}
	var b strings.Builder
	pendingDash := false
	for _, r := range norm.NFKD.String(s) {
		if unicode.Is(unicode.Mn, r) { // combining mark from the decomposition
			continue
		}
		r = unicode.ToLower(r)
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			if pendingDash && b.Len() > 0 {
				b.WriteByte('-')
			}
			pendingDash = false
			b.WriteRune(r)
		default:
			pendingDash = true
		}
	}
	out := b.String()
	if len(out) > limit {
		out = strings.TrimRight(out[:limit], "-")
	}
	return out
}

// Suffix returns a short deterministic discriminator ("-xxxxx", 5 hex
// chars of sha256) of the RAW pre-normalization value, used to break
// collisions between distinct inputs that normalize identically.
func Suffix(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return "-" + hex.EncodeToString(sum[:])[:5]
}

// IdentitySegment is the {user} segment for an account whose username
// normalizes to NOTHING — Kubernetes namespace names are DNS-1123, so a
// Cyrillic, CJK, Greek or Arabic username leaves no character behind and
// every such account would otherwise land in the same namespace.
//
// It joins the FIRST and LAST groups of the account id
// ("a1b2c3d4-…-ef1234567890" → "a1b2c3d4-ef1234567890"). Predictable
// rather than hashed on purpose: an admin reading a namespace name finds
// the account with a prefix query, which a one-way hash of the username
// would not allow, and the name then derives from the same key as the
// ownership label. 21 characters, so a pattern leaving less than that
// per token truncates it — the head stays queryable.
func IdentitySegment(userID string) string {
	parts := strings.Split(userID, "-")
	seg := parts[0]
	if len(parts) > 1 {
		seg += "-" + parts[len(parts)-1]
	}
	return Sanitize(seg)
}

// BuiltinNamespacePattern is the last resort of the precedence chain
// (template pattern > operator env pattern > this): one namespace per
// user. The default isolates because the namespace is the unit every
// per-user protection attaches to — ownership label, policy-derived
// ResourceQuota, default-deny NetworkPolicy — and because the webhook
// already recognizes the "waas-<user>" prefix as the owner's territory:
// with this pattern the default placement and the ownership rule are the
// same statement. A SHARED namespace remains a legitimate choice, but an
// EXPLICIT admin one (a literal pattern such as "waas-workspaces" in the
// template or in WAAS_DEFAULT_NAMESPACE_PATTERN): it hosts several
// owners, so it gets neither ownership label nor auto-quota.
const BuiltinNamespacePattern = "waas-" + TokenUser

// PersonalNamespace returns the namespace the built-in per-user default
// resolves to for username: the ONLY way to ask "which namespace is this
// user's own". It goes through ResolveNamespace, so it inherits the token
// budgeting, the truncation and the deterministic suffix — recomposing
// "waas-" + Sanitize(user) by hand looks equivalent but diverges above
// the token budget (a username sanitizing to more than 58 characters
// resolves to a truncated+suffixed namespace), and a caller comparing
// against the hand-made form then fails to recognize a user's own
// namespace: no ownership label, no quota, no placement right.
// Empty (never expected for the constant built-in pattern) means "no
// personal namespace" — callers must not treat it as a match.
func PersonalNamespace(username, userID string) string {
	ns, err := ResolveNamespace(BuiltinNamespacePattern, PatternValues{User: username, UserID: userID})
	if err != nil {
		return ""
	}
	return ns
}

// IsPersonalNamespaceOf reports whether ns is username's own namespace,
// or one derived from it ("<personal>-lab"). THE single expression of
// that rule: the webhook admits placement with it and the operator
// decides ownership labelling and auto-quota with it, and the two must
// agree — a namespace one of them calls personal and the other does not
// gets a quota without an owner, or an owner without a quota.
//
// It is a NAME rule, not proof of ownership: "waas-alice-lab" is the
// personal namespace of the user alice-lab, so alice must not walk into
// it just because the string starts with hers. Callers that grant
// something (placement, ownership) check the existing namespace's owner
// label on top — see the webhook's checkPlacementOwnership.
func IsPersonalNamespaceOf(username, userID, ns string) bool {
	userNS := PersonalNamespace(username, userID)
	if userNS == "" || ns == "" {
		return false
	}
	return ns == userNS || strings.HasPrefix(ns, userNS+"-")
}

// Placeholder documents one pattern token: THE source the UI contextual
// help and the docs render — never a hand-maintained copy.
type Placeholder struct {
	Token       string `json:"token"`
	Source      string `json:"source"`
	Description string `json:"description"`
}

// Placeholders lists every token a namespace pattern may use, with its
// value source. Every value is sanitized (NFKD, lowercase, DNS-1123)
// before entering a name; none can be absent at creation time.
func Placeholders() []Placeholder {
	return []Placeholder{
		{Token: TokenUser, Source: "username (the account's label, not its UUID)", Description: "owner of the workspace"},
		{Token: TokenWorkspace, Source: "workspace displayName", Description: "the workspace being created"},
		{Token: TokenTemplateName, Source: "WorkspaceTemplate metadata.name", Description: "template the workspace is stamped from"},
		{Token: TokenOS, Source: "WorkspaceTemplate spec.os", Description: "linux or windows — the actual provisioning path"},
	}
}

// PatternValues carries the resolved raw values, one per placeholder.
// UserID is not a placeholder: it is the account id the {user} token
// falls back on when the username normalizes to nothing (IdentitySegment).
// Every caller resolving a real workspace has it — omit it only where no
// account exists yet, and accept that such a username then fails to
// resolve rather than silently merging with another.
type PatternValues struct {
	User         string
	UserID       string
	Workspace    string
	TemplateName string
	OS           string
}

func (v PatternValues) byToken() map[string]string {
	return map[string]string{
		TokenUser:         v.User,
		TokenWorkspace:    v.Workspace,
		TokenTemplateName: v.TemplateName,
		TokenOS:           v.OS,
	}
}

// tokenRE matches {anything} so unknown placeholders are REJECTED, never
// silently resolved to an empty string (a typo like {grup} must fail).
var tokenRE = regexp.MustCompile(`\{[^{}]*\}`)

// EffectivePattern applies the precedence chain: the template's pattern
// when set, else the operator-wide pattern (env), else the built-in.
// Changing the global pattern only affects NEW workspaces: the resolved
// value is frozen into spec.targetNamespace at creation.
func EffectivePattern(templatePattern, globalPattern string) string {
	if templatePattern != "" {
		return templatePattern
	}
	if globalPattern != "" {
		return globalPattern
	}
	return BuiltinNamespacePattern
}

// ResolveNamespace expands a placement namespace pattern. Every token
// value is sanitized; a value that must be TRUNCATED to fit its budget
// gets a deterministic short hash of the raw value appended, so two long
// distinct values can never silently merge into the same namespace.
// The literal parts of the pattern are the admin's to get right — they
// are validated, not rewritten. Empty pattern = no placement (legacy).
func ResolveNamespace(pattern string, values PatternValues) (string, error) {
	if pattern == "" {
		return "", nil
	}
	known := values.byToken()

	// Strict token scan: reject unknown placeholders and stray braces.
	tokens := tokenRE.FindAllString(pattern, -1)
	literalLen := len(pattern)
	for _, tok := range tokens {
		if _, ok := known[tok]; !ok {
			return "", fmt.Errorf("unknown placeholder %s (known: %s)", tok, knownTokens())
		}
		literalLen -= len(tok)
	}
	if rest := tokenRE.ReplaceAllString(pattern, ""); strings.ContainsAny(rest, "{}") {
		return "", fmt.Errorf("malformed pattern %q: unbalanced braces", pattern)
	}

	// Budget the tokens so the expansion always fits: split the remaining
	// space evenly across the token occurrences.
	budget := MaxLabel
	if len(tokens) > 0 {
		budget = (MaxLabel - literalLen) / len(tokens)
	}
	if budget < 1 {
		return "", fmt.Errorf("placement namespace pattern %q leaves no room for its tokens", pattern)
	}

	var tokenErr error
	out := tokenRE.ReplaceAllStringFunc(pattern, func(tok string) string {
		raw := known[tok]
		// A username with no DNS-usable character resolves through the
		// account id instead: falling back on Sanitize's "x" would put
		// every such account in one namespace (see IdentitySegment).
		if tok == TokenUser && normalizeLabel(raw, MaxLabel) == "" {
			if values.UserID == "" {
				tokenErr = fmt.Errorf("username %q leaves no DNS-1123 character and no account id was supplied to fall back on", raw)
				return ""
			}
			raw = IdentitySegment(values.UserID)
		}
		return fitSegment(raw, budget)
	})
	if tokenErr != nil {
		return "", tokenErr
	}
	if err := ValidateLabel(out); err != nil {
		return "", fmt.Errorf("placement namespace pattern %q resolves to an invalid namespace name: %w", pattern, err)
	}
	return out, nil
}

// fitSegment sanitizes one placeholder value into its budget. Values
// that fit stay readable; values that would be truncated carry Suffix()
// of the RAW value (deterministic: the same input always lands in the
// same namespace) so truncation cannot cause silent collisions.
func fitSegment(raw string, budget int) string {
	sanitized := Sanitize(raw)
	if len(sanitized) <= budget {
		return sanitized
	}
	suffix := Suffix(raw) // "-xxxxx"
	head := budget - len(suffix)
	if head < 1 {
		head = 1
	}
	return SanitizeWithLimit(raw, head) + suffix
}

// ValidatePattern checks a pattern statically (unknown tokens, room for
// expansion, literal validity) by resolving it with sample values. Used
// by the template webhook, the api-server template editor and the
// operator's startup check of the global env pattern.
func ValidatePattern(pattern string) error {
	_, err := ResolveNamespace(pattern, PatternValues{
		User: "sample-user", Workspace: "sample-workspace",
		TemplateName: "sample-template", OS: "linux",
	})
	return err
}

func knownTokens() string {
	names := make([]string, 0, len(Placeholders()))
	for _, p := range Placeholders() {
		names = append(names, p.Token)
	}
	return strings.Join(names, " ")
}

// ValidateLabel checks that s already is a DNS-1123 label (it does not
// normalize — use it on resolved/explicit values).
func ValidateLabel(s string) error {
	if s == "" {
		return fmt.Errorf("empty name")
	}
	if len(s) > MaxLabel {
		return fmt.Errorf("%q is longer than %d characters", s, MaxLabel)
	}
	for i, r := range s {
		ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || (r == '-' && i > 0 && i < len(s)-1)
		if !ok {
			return fmt.Errorf("%q is not a valid DNS-1123 label (lowercase alphanumerics and inner dashes only)", s)
		}
	}
	return nil
}
