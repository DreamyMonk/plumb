import { addressProblem, AI_PROVIDERS, PROVIDER_INFO, type AiCheck, type AiProvider } from "@shared/ai-providers";
import type { SettingsView } from "@shared/desktop";
import { useId, useState } from "react";
import { notifySettings } from "@/lib/client";
import { Button, Field, inputClass, Select } from "./ui";

/** Chooses the AI service, model and key. Keys go to the desktop shell and never come back to a screen. */
export function AiSetup({ settings, onSaved }: { settings: SettingsView; onSaved: (settings: SettingsView) => void }) {
  const { ai } = settings;
  const modelOf = (name: AiProvider) => ai.models[name] ?? PROVIDER_INFO[name].defaultModel ?? "";
  const addressOf = (name: AiProvider) => ai.addresses[name] ?? PROVIDER_INFO[name].address ?? "";

  const [provider, setProvider] = useState<AiProvider>(ai.provider);
  const [model, setModel] = useState(modelOf(ai.provider));
  const [address, setAddress] = useState(addressOf(ai.provider));
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<AiCheck | null>(null);
  const listId = useId();

  const info = PROVIDER_INFO[provider];
  const keyState = ai.keys[provider];
  const problem = info.ownAddress && address.trim() ? addressProblem(address.trim()) : null;
  const complete = !problem && (!info.ownAddress || address.trim()) && (info.key === "optional" || key.trim() || keyState !== "none");

  const choose = (name: AiProvider) => {
    setProvider(name);
    setModel(modelOf(name));
    setAddress(addressOf(name));
    setKey("");
    setCheck(null);
  };

  const save = async (newKey: string | null | undefined) => {
    setBusy(true);
    setCheck(null);
    try {
      const result = await window.plumb.settings.setAi({ provider, model: model.trim(), ...(info.ownAddress ? { address: address.trim() } : {}), ...(newKey === undefined ? {} : { key: newKey }) });
      setKey("");
      setCheck(newKey === null ? null : result.check);
      onSaved(result.settings);
      notifySettings();
    } catch (e) {
      setCheck({ ok: false, message: e instanceof Error ? e.message : String(e), models: [] });
    } finally {
      setBusy(false);
    }
  };

  const keyHint =
    keyState === "saved" ? "A key is saved. Enter a new one to replace it." : keyState === "environment" ? `Using the key from the ${info.envKeys.join(" or ")} environment variable.` : info.key === "optional" ? "Only if the service asks for one." : undefined;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (complete) void save(key.trim() || undefined);
      }}
    >
      <div className="grid gap-3">
        <Field label="AI service" hint={info.help}>
          <Select value={provider} onChange={(value) => choose(value as AiProvider)} options={AI_PROVIDERS.map((name) => ({ value: name, label: PROVIDER_INFO[name].label }))} />
        </Field>
        {info.ownAddress ? (
          <Field label="Address" hint={problem ?? undefined}>
            <input className={`${inputClass} font-mono text-[12.5px]`} autoComplete="off" spellCheck={false} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="https://example.com/v1" />
          </Field>
        ) : null}
        <Field label="API key" hint={keyHint}>
          <input className={`${inputClass} font-mono text-[12.5px]`} type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
        </Field>
        <Field label="Model" hint={check?.models.length ? `${check.models.length} to choose from. Type to search.` : "Leave empty to see what the service offers."}>
          <input className={`${inputClass} font-mono text-[12.5px]`} autoComplete="off" spellCheck={false} list={listId} value={model} onChange={(event) => setModel(event.target.value)} />
          <datalist id={listId}>
            {check?.models.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </datalist>
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!complete}>Save and test</Button>
        {keyState === "saved" ? <Button type="button" variant="ghost" disabled={busy} onClick={() => void save(null)}>Remove key</Button> : null}
        {info.keyUrl ? <a className="text-accent underline text-[13px]" href={info.keyUrl} target="_blank" rel="noreferrer noopener">Get a key</a> : null}
      </div>
      {check ? <p role="status" className={`mt-2 text-[13px] ${check.ok ? "text-good" : "text-bad"}`}>{check.message}</p> : null}
    </form>
  );
}
