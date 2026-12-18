import { defineModule } from "@hub/sdk";
import { manifest } from "./manifest";
import { RecipesPanel } from "./frontend/Panel";

// Entry point only — the UI lives in ./frontend/. gen-modules.mjs looks for
// this file, so it stays at the root.
export default defineModule({ manifest, Panel: RecipesPanel });
