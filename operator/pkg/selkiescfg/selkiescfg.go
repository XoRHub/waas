// Package selkiescfg names what the operator driver and the template
// validation share about selkies desktops (the linuxserver.io Selkies
// images). The env WaaS owns there is in the settings catalogue
// (operator/pkg/params).
package selkiescfg

// EnvPassword is the images' HTTP Basic password variable; unset, the
// web endpoint has no authentication at all. Not operator-owned: like
// kasmvnc's VNC_PW, a template may bring its own.
const EnvPassword = "PASSWORD"
