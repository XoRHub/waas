import { KasmVNCConfigView } from '@/components/ProtocolTabs';

// The effective admin-managed config.
export function ConfigSection({ config }: { config: string }) {
  return (
    <section className="space-y-2">
      <KasmVNCConfigView config={config} variant="effective" />
    </section>
  );
}
