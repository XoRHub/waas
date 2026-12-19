#!/usr/bin/env python3
"""Render a digest-pinned Selkies Plasma workspace image and template."""
import argparse
import json
import re

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--image", required=True, help="Qualified OCI image reference pinned by digest")
parser.add_argument("--arch", required=True, help="Kubernetes node architecture label, for example amd64 or arm64")
parser.add_argument("--namespace", default="waas")
parser.add_argument("--name", default="selkies-plasma-example")
parser.add_argument("--display-mode", default="dual", choices=["fixed", "dual"])
args = parser.parse_args()

if not re.fullmatch(r"[a-z0-9][a-z0-9._:/-]*/[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}", args.image):
    parser.error("Use a qualified image repository pinned to an OCI manifest digest.")
if not re.fullmatch(r"[a-z0-9]+", args.arch):
    parser.error("Architecture must be a Kubernetes node architecture label.")
for value in (args.namespace, args.name):
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", value):
        parser.error("Namespace and template name must be valid Kubernetes DNS labels.")

annotations = {
    "waas.xorhub.io/selkies-nested-wayland": "true",
    "waas.xorhub.io/selkies-plasma-desktop": "true",
}

def resource(kind, spec):
    return {
        "apiVersion": "waas.xorhub.io/v1alpha1",
        "kind": kind,
        "metadata": {"name": args.name, "namespace": args.namespace, "annotations": annotations},
        "spec": spec,
    }

image = resource("WorkspaceImage", {
    "displayName": "Selkies Plasma example", "image": args.image, "enabled": True,
    "protocols": ["selkies"], "architectures": [args.arch],
})

config = f'''display_mode: {args.display_mode}
encoder: h264enc
video_crf: "18,5-50"
framerate: "30,15-60"
video_bitrate: "12000,500-20000"
congestion_control: true
ui_show_sidebar: true
resize_min_short_side: 720
mac_option_as_alt: true
ui_unfocused_image: none
video_lossless_still: true
'''
if args.display_mode == "fixed":
    config += "manual_width: 1920\nmanual_height: 1080\n"

budget = {"cpu": "2", "memory": "4Gi"}
template = resource("WorkspaceTemplate", {
    "displayName": "Selkies Plasma example", "image": args.image, "os": "linux",
    "placement": {"namespace": "waas-{user}-{workspace}"},
    "protocols": [{"name": "selkies", "port": 8080, "default": True}],
    "homeSize": "1Gi", "resources": {"requests": budget, "limits": budget},
    "selkiesConfig": config,
    "workload": {
        "kind": "Pod",
        "podSecurityContext": {"fsGroup": 1000, "runAsNonRoot": True, "seccompProfile": {"type": "RuntimeDefault"}},
        "securityContext": {"runAsUser": 1000, "runAsGroup": 1000, "readOnlyRootFilesystem": True,
                            "allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}},
        "volumes": [{"name": "tmp", "emptyDir": {}},
                    {"name": "shm", "emptyDir": {"medium": "Memory", "sizeLimit": "256Mi"}}],
        "volumeMounts": [{"name": "tmp", "mountPath": "/tmp"}, {"name": "shm", "mountPath": "/dev/shm"}],
    },
})
print(json.dumps({"apiVersion": "v1", "kind": "List", "items": [image, template]}, indent=2))
