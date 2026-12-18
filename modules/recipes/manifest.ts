import type { ModuleManifest } from "@hub/sdk";

export const manifest: ModuleManifest = {
  name: "recipes",
  title: "Recipes",
  version: "0.1.0",
  description:
    "The family's saved recipes: browse, add, edit and photograph them, then queue a few " +
    "and send their ingredients to a to-do list as groceries.",
  // Designed as a full-screen view (its own dashboard tab), like the month calendar.
  defaultSize: { w: 12, h: 6 },
  hasBackend: true,
  hasFrontend: true,
  hotkey: "r",
};

export default manifest;
