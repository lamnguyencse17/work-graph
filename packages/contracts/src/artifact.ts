import { z } from "zod";

/** Whether the copy a run left on disk is still there to read. */
export const artifactStatusSchema = z.enum(["available", "unavailable"]);
export type ArtifactStatus = z.infer<typeof artifactStatusSchema>;
import {
  idSchema,
  intIdSchema,
  nodeIdSchema,
  timestampSchema,
} from "./scalars";

/**
 * One run's copy of a file. `artifacts` keeps the row a reader opens — the newest
 * copy of a name — and this is the history behind it: every run that wrote that
 * name, in the order it wrote it. The copy is stored under its own path, because
 * every run of a card writes into the same workspace and a version that pointed at
 * the run's file would serve the newest bytes under an older run's number.
 */
export const artifactVersionSchema = z
  .object({
    id: idSchema,
    artifact_id: idSchema,
    node_id: nodeIdSchema,
    run_id: intIdSchema,
    name: z.string().min(1),
    media_type: z.string().min(1),
    size_bytes: z.number().int().nonnegative(),
    /** Counted within a name, oldest first, so a chip can say `v2 · #19`. */
    version: z.number().int().positive(),
    created_at: timestampSchema,
  })
  .strict();
export type ArtifactVersion = z.infer<typeof artifactVersionSchema>;
