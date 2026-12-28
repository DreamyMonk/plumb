import type { Preferences, SettingsView } from "@shared/desktop";
import { FolderOpen } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { ApiKeyForm } from "@/components/ApiKeyForm";
import { BringOver } from "@/components/BringOver";
import { Button, Card, Field, inputClass, Note, PageHeader, Spinner } from "@/components/ui";
import { notifySettings } from "@/lib/client";

function Section({ title, about, children }: { title: string; about: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-5">
      <h2 className="font-semibold">{title}</h2>
      <p className="text-[13px] text-ink-2 mt-0.5 mb-4">{about}</p>
      {children}
    </Card>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-start gap-2.5 cursor-pointer">
      <input type="checkbox" className="mt-1" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-[12.5px] text-ink-3">{hint}</span>
      </span>
    </label>
  );
}

function KafkaForm({ settings, onSaved }: { settings: SettingsView; onSaved: (settings: SettingsView) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const saved = settings.kafkaCredentials === "saved";
  const store = async (credentials: { username: string; password: string } | null) => {
    onSaved(await window.plumb.settings.setKafkaCredentials(credentials));
    setUsername("");
    setPassword("");
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void store({ username, password });
      }}
    >
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Username"><input className={inputClass} autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} /></Field>
        <Field label="Password"><input className={inputClass} type="password" autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} /></Field>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button type="submit" disabled={!username.trim() || !password.trim()}>Save</Button>
        {saved ? <Button type="button" variant="ghost" onClick={() => void store(null)}>Remove</Button> : null}
        {saved ? <span className="text-[12.5px] text-ink-3">Saved. Enter new details to replace them.</span> : null}
      </div>
    </form>
  );
}

function PortField({ port, onSave }: { port: number; onSave: (port: number) => void }) {
  const [draft, setDraft] = useState(String(port));
  const value = Number(draft);
  const valid = Number.isInteger(value) && value >= 1024 && value <= 65535;
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave(value);
      }}
    >
      <div className="w-36"><Field label="Port"><input className={inputClass} inputMode="numeric" value={draft} onChange={(event) => setDraft(event.target.value)} /></Field></div>
      <Button type="submit" disabled={!valid || value === port}>Save port</Button>
    </form>
  );
}

const SOURCE_URL = "https://github.com/DreamyMonk/plumb";

export function SettingsPage() {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.plumb.settings.get().then(setSettings, (e) => setError(String(e)));
  }, []);

  const update = async (patch: Partial<Preferences>) => {
    try {
      setSettings(await window.plumb.settings.update(patch));
      setError(null);
      notifySettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 md:px-8 py-8">
      <PageHeader title="Settings" subtitle={settings ? `Plumb ${settings.version}` : undefined} />
      {error ? <div className="mb-4"><Note tone="bad">{error}</Note></div> : null}
      {!settings ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          {settings.canSaveSecrets ? null : <Note>This computer has no secure place to save secrets, so keys and passwords are forgotten when Plumb closes.</Note>}

          <Section title="AI" about="Chat, AI review, metric suggestions and dashboard building send table and column names, statistics and small samples to an online AI service, with personal data masked first. You pay that service for what you use. Everything else runs on this computer.">
            <ApiKeyForm saved={settings.apiKey === "saved"} onSaved={setSettings} />
            {settings.apiKey === "environment" ? <p className="mt-2 text-[12.5px] text-ink-3">Using the key from the ANTHROPIC_API_KEY environment variable.</p> : null}
          </Section>

          <Section title="Background" about="Streams and alerts work while Plumb is running.">
            <Toggle label="Keep running when the window is closed" hint="Plumb stays in the system tray. Quit it from there." checked={settings.keepRunning} onChange={(keepRunning) => void update({ keepRunning })} />
          </Section>

          <Section title="HTTP streams" about="The port your pipelines send data to. It's open only while you have an HTTP stream, and every request needs that stream's token.">
            <PortField key={settings.ingestPort} port={settings.ingestPort} onSave={(ingestPort) => void update({ ingestPort })} />
            <div className="mt-4">
              <Toggle
                label="Accept data from other computers"
                hint="Off means only programs on this computer can send. On uses unencrypted HTTP, so use it only on a network you trust."
                checked={settings.ingestLan}
                onChange={(ingestLan) => void update({ ingestLan })}
              />
            </div>
          </Section>

          <Section title="Kafka sign-in" about="Only for clusters that use SASL, such as Confluent Cloud.">
            <KafkaForm settings={settings} onSaved={setSettings} />
          </Section>

          <Section title="Your data" about={<>Everything is stored in <span className="font-mono text-[12px] break-all">{settings.dataFolder}</span>. Uninstalling Plumb leaves it there.</>}>
            <div className="space-y-4">
              <Button type="button" onClick={() => void window.plumb.data.openFolder()}><FolderOpen size={14} /> Open data folder</Button>
              <div>
                <p className="text-[13px] text-ink-2 mb-2">Bring data over from the older Plumb that ran in the browser:</p>
                <BringOver />
              </div>
            </div>
          </Section>

          <Section title="About" about="Plumb is free software under the GNU Affero General Public License, version 3 or later. It comes with no warranty.">
            <div className="flex gap-4 text-[13px]">
              <a className="text-accent underline" href={SOURCE_URL} target="_blank" rel="noreferrer noopener">Source code</a>
              <a className="text-accent underline" href={`${SOURCE_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer noopener">License</a>
            </div>
          </Section>
        </div>
      )}
    </div>
  );
}
