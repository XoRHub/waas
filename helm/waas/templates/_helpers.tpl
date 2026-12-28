{{- define "waas.name" -}}
{{ .Release.Name }}
{{- end }}

{{- define "waas.labels" -}}
app.kubernetes.io/part-of: waas
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- with .Values.global.labels }}
{{ toYaml . }}
{{- end }}
{{- end }}

{{/*
Pod-level labels: global.labels merged with the component's own
podLabels (the static app.kubernetes.io/name|instance selector labels
are NOT part of this — they're written directly at each callsite so
they can never be overridden by a stray global/podLabels key with the
same name). Usage:
  {{ include "waas.podLabels" (dict "root" $ "podLabels" .Values.operator.podLabels) }}
Returns "" when both are empty.
*/}}
{{- define "waas.podLabels" -}}
{{- $merged := mergeOverwrite (dict) (.root.Values.global.labels | default dict) (.podLabels | default dict) -}}
{{- if $merged -}}
{{ toYaml $merged }}
{{- end -}}
{{- end -}}

{{/*
Deployment/StatefulSet-level annotations: global.annotations merged with
the component's own deploymentAnnotations. Usage:
  {{ include "waas.deploymentAnnotations" (dict "root" $ "annotations" .Values.operator.deploymentAnnotations) }}
Returns "" (nothing to render) when both are empty.
*/}}
{{- define "waas.deploymentAnnotations" -}}
{{- $merged := mergeOverwrite (dict) (.root.Values.global.annotations | default dict) (.annotations | default dict) -}}
{{- if $merged -}}
{{ toYaml $merged }}
{{- end -}}
{{- end -}}

{{/*
Pod-level annotations: global.annotations, the component's own
podAnnotations, and (only when "port" is given) the scrapeAnnotations
toggle — merged into one map. Usage:
  {{ include "waas.podAnnotations" (dict "root" $ "podAnnotations" .Values.operator.podAnnotations "port" 8080) }}
Omit "port" for components with no /metrics endpoint. Returns "" when
nothing applies.
*/}}
{{- define "waas.podAnnotations" -}}
{{- $merged := mergeOverwrite (dict) (.root.Values.global.annotations | default dict) (.podAnnotations | default dict) -}}
{{- if and .port .root.Values.metrics.enabled .root.Values.metrics.scrapeAnnotations -}}
{{- $merged = mergeOverwrite $merged (dict "prometheus.io/scrape" "true" "prometheus.io/port" (.port | toString) "prometheus.io/path" "/metrics") -}}
{{- end -}}
{{- if $merged -}}
{{ toYaml $merged }}
{{- end -}}
{{- end -}}

{{- define "waas.tag" -}}
{{ .Values.image.tag | default .Chart.AppVersion }}
{{- end }}

{{/* CR namespace: defaults to the release namespace (same place the
platform pods run) unless workspaces.namespace is set explicitly. */}}
{{- define "waas.workspacesNamespace" -}}
{{ .Values.workspaces.namespace | default .Release.Namespace }}
{{- end }}

{{/* The hostnames the portal is reached at, as a JSON list: ingress.host
with the Ingress, httpRoute.hostnames (ingress.host when empty) with the
HTTPRoute, ingress.host when the chart routes nothing itself. */}}
{{- define "waas.portalHosts" -}}
{{- $hosts := list -}}
{{- if .Values.ingress.enabled -}}
{{- $hosts = list .Values.ingress.host -}}
{{- end -}}
{{- if .Values.httpRoute.enabled -}}
{{- $hosts = concat $hosts (.Values.httpRoute.hostnames | default (list .Values.ingress.host)) -}}
{{- end -}}
{{- $hosts | default (list .Values.ingress.host) | uniq | toJson -}}
{{- end }}

{{/* desktops.host, checked. A bare hostname: the Ingress, the HTTPRoute,
wwt and the portal's CSP each take it as one, on the portal's scheme and
port. Not one of the portal's own names, a wildcard's included: wwt would
refuse the portal's routes there. And the portal on one name only: wwt
names that origin to the desktops' pages, the one allowed to frame them. */}}
{{- define "waas.desktopsHost" -}}
{{- with .Values.desktops.host -}}
{{- $host := lower . -}}
{{- if not (regexMatch "^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$" $host) -}}
{{- fail "desktops.host must be a bare hostname, without scheme, port or path (e.g. desktops.waas.example.com)" -}}
{{- end -}}
{{- range concat (list $.Values.ingress.host) $.Values.httpRoute.hostnames -}}
{{- if or (eq (lower .) $host) (and (hasPrefix "*." .) (hasSuffix (lower (trimPrefix "*" .)) $host)) -}}
{{- fail (printf "desktops.host must differ from the portal's hostnames (ingress.host, httpRoute.hostnames): %s" .) -}}
{{- end -}}
{{- end -}}
{{- $portal := include "waas.portalHosts" $ | fromJsonArray -}}
{{- if or (ne (len $portal) 1) (contains "*" (first $portal)) -}}
{{- fail (printf "desktops.host needs the portal on exactly one hostname, not a wildcard; got: %s" (join ", " $portal)) -}}
{{- end -}}
{{ $host }}
{{- end -}}
{{- end }}
