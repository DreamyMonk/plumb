/// <reference types="vite/client" />
import type { PlumbBridge } from "@shared/desktop";

declare global {
  interface Window {
    plumb: PlumbBridge;
  }
}
