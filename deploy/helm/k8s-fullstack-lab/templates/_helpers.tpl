{{- define "k8s-lab.commonLabels" -}}
app.kubernetes.io/part-of: k8s-fullstack-lab
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
{{- end -}}

{{- define "k8s-lab.antiAffinity" -}}
affinity:
  podAntiAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        podAffinityTerm:
          labelSelector:
            matchLabels:
              app: {{ . }}
          topologyKey: kubernetes.io/hostname
{{- end -}}
