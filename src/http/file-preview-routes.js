// HTTP face of the file-preview Ability (reference provider: fd-knowledge).
//
// This is a capability endpoint, not a knowledge-base page route: any host
// (知库 workbench, 壹座, FACET, packs) can call the same contract. It never
// touches file bytes; callers keep their own authenticated byte routes.

import { filePreviewAbilityDescriptor, resolvePreviewPlan } from "../core/file-preview-ability.js";

export function registerFilePreviewRoutes({ app }) {
  app.get("/api/file-preview/ability", (_req, res) => {
    res.setHeader("cache-control", "no-store");
    res.json({ ok: true, ...filePreviewAbilityDescriptor() });
  });

  app.get("/api/file-preview/plan", (req, res) => {
    const rawName = req.query?.name;
    const rawMime = req.query?.mime;
    const name = typeof rawName === "string" ? rawName : "";
    const mime = typeof rawMime === "string" ? rawMime : "";
    if (!name.trim() && !mime.trim()) {
      res.setHeader("cache-control", "no-store");
      return res.status(400).json({
        ok: false,
        error: "file_preview_plan_input_required",
        message: "name or mime query parameter is required",
      });
    }
    res.setHeader("cache-control", "no-store");
    res.json({
      ok: true,
      schema: "file-preview-plan/1",
      plan: resolvePreviewPlan({ name, mime }),
    });
  });
}
