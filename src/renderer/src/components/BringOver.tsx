import { FolderInput } from "lucide-react";
import { useState } from "react";
import { notifyDatasets } from "@/lib/client";
import { Button } from "./ui";

/** Copies the workspace from the older, browser-based Plumb. */
export function BringOver({ onDone }: { onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ done: boolean; message: string } | null>(null);

  const start = async () => {
    setBusy(true);
    setResult(null);
    try {
      const next = await window.plumb.data.bringOver();
      setResult(next);
      if (next.done) {
        notifyDatasets();
        onDone?.();
      }
    } catch (e) {
      setResult({ done: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Button type="button" busy={busy} onClick={() => void start()}><FolderInput size={14} /> Choose old Plumb folder</Button>
      {result?.message ? <p role="status" className={`mt-2 text-[13px] break-words ${result.done ? "text-good" : "text-bad"}`}>{result.message}</p> : null}
    </div>
  );
}
