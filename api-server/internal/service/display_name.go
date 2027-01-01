package service

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/xorhub/waas/api-server/internal/apierror"
)

const maxDisplayNameRunes = 100

// forbiddenInDisplayName matches what would break or reorder the line a name
// is shown on. Not all of Cf: the zero-width (non-)joiners are part of
// ordinary writing and emoji.
func forbiddenInDisplayName(r rune) bool {
	return unicode.In(r, unicode.Cc, unicode.Zl, unicode.Zp, unicode.Bidi_Control)
}

// validateDisplayName checks a name typed by a user, reported under field. A
// name showing nothing is returned empty, which clears it.
func validateDisplayName(field, name string) (string, error) {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > maxDisplayNameRunes {
		return "", apierror.BadRequest(fmt.Sprintf("%s: at most %d characters", field, maxDisplayNameRunes))
	}
	if strings.ContainsFunc(name, forbiddenInDisplayName) {
		return "", apierror.BadRequest(field + ": control characters, line breaks and text direction controls are not accepted")
	}
	if showsNothing(name) {
		return "", nil
	}
	return name, nil
}

// cleanDisplayName makes a name from the identity provider acceptable instead
// of refusing it: a login never fails over a name.
func cleanDisplayName(name string) string {
	name = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		switch {
		case unicode.Is(unicode.Bidi_Control, r):
			return -1
		case forbiddenInDisplayName(r):
			return ' '
		}
		return r
	}, name)), " ")
	if runes := []rune(name); len(runes) > maxDisplayNameRunes {
		name = strings.TrimSpace(string(runes[:maxDisplayNameRunes]))
	}
	if showsNothing(name) {
		return ""
	}
	return name
}
