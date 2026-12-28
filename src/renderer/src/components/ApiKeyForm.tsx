import type { KeyCheck, SettingsView } from "@shared/desktop";
import { useState } from "react";
import { notifySettings } from "@/lib/client";
import { Button, Field, inputClass } from "./ui";

const KEYS_URL = "https://platform.claude.com/settings/keys";

/** Saves the AI key. The key goes to the desktop shell and never comes back to a screen. */
export function ApiKeyForm({ saved, onSaved }: { saved: boolean; onSaved: (settings: SettingsView) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<KeyCheck | null>(null);

  const store = async (value: string | null) => {
    setBusy(true);
    setCheck(null);
    try {
      const result = await window.plumb.settings.setApiKey(value);
      setKey("");
      setCheck(result.check);
      onSaved(result.settings);
      notifySettings();
    } catch (e) {
      setCheck({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (key.trim()) void store(key.trim());
      }}
    >
      <Field label="API key" hint={saved ? "A key is saved. Enter a new one to replace it." : undefined}>
        <input className={`${inputClass} font-mono text-[12.5px]`} type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} placeholder="sk-ant-…" />
      </Field>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!key.trim()}>Save key</Button>
        {saved ? <Button type="button" variant="ghost" disabled={busy} onClick={() => void store(null)}>Remove key</Button> : null}
        <a className="text-accent underline text-[13px]" href={KEYS_URL} target="_blank" rel="noreferrer noopener">Get a key</a>
      </div>
      {check ? <p role="status" className={`mt-2 text-[13px] ${check.ok ? "text-good" : "text-bad"}`}>{check.message}</p> : null}
    </form>
  );
}
