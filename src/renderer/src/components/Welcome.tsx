import type { SettingsView } from "@shared/desktop";
import { useEffect, useState } from "react";
import { AiSetup } from "./AiSetup";
import { BringOver } from "./BringOver";
import { Card } from "./ui";

/** Shown while the workspace is empty. */
export function Welcome({ onDataChanged }: { onDataChanged: () => void }) {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  useEffect(() => {
    void window.plumb.settings.get().then(setSettings);
  }, []);
  if (!settings) return null;
  return (
    <Card className="p-5">
      <h2 className="font-semibold">Welcome to Plumb</h2>
      <p className="text-ink-2 mt-0.5">Your tables, chats and dashboards are stored in a folder on this computer. Add files below, or load the sample data to look around.</p>
      <div className="mt-4 grid md:grid-cols-2 gap-6">
        <div>
          <h3 className="font-medium">{settings.ai.ready ? "AI is set up" : "Turn on the AI (optional)"}</h3>
          <p className="text-[13px] text-ink-2 mt-0.5 mb-3">
            {settings.ai.ready
              ? "Chat, dashboards and AI review are ready."
              : "Chat, dashboards and AI review use the AI model you choose: an online service with your own key, or one running on this computer. Importing, cleaning, forecasts and alerts work without it."}
          </p>
          <AiSetup settings={settings} onSaved={setSettings} />
        </div>
        <div>
          <h3 className="font-medium">Used Plumb in the browser before?</h3>
          <p className="text-[13px] text-ink-2 mt-0.5 mb-3">Copy over your tables, chats and dashboards. The old folder isn&apos;t changed.</p>
          <BringOver onDone={onDataChanged} />
        </div>
      </div>
    </Card>
  );
}
