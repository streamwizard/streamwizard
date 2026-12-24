import type { ComponentType, ReactNode } from "react";
import type { KeyedNode } from "@repo/supabase/queries/obs-nodes/node-keys";
import type { z } from "zod";
import type { DataColumn } from "@/components/shared/data-list";
import type { DataResult } from "@/lib/actions/action-error";

/** What the Manage tab needs to know of every node, whatever its kind. */
export interface ManagedNode {
  id: string;
  name: string;
  status: string;
  created_at: string;
}

/** Everything in which the Manage tab of OBS nodes differs from that of ingest nodes. */
export interface NodeKind<Node, Form> {
  title: string;
  description: string;
  addTitle: string;
  addDescription: string;
  editTitle: string;
  /** Under the install command, which is shown once. */
  installDescription: string;
  /** What keeps running on the box after a delete: "instances" or "sessions". */
  leftRunning: string;
  /** For replacing and revoking the key a node signs in with (node-key-dialog.tsx). */
  keys: {
    of: KeyedNode;
    /** What the node gets no more of after a revoke. */
    work: string;
    /** What a revoke leaves alone. */
    afterRevoke: string;
    /** What the replace command interrupts. */
    restart: string;
    /** Where to run that command. */
    runCommand: string;
  };

  namePlaceholder: string;
  schema: z.ZodType<unknown>;
  emptyForm: Form;
  formOf: (node: Node) => Form;
  /** The form's own fields, under the name. */
  Fields: ComponentType<{ form: Form; setForm: (form: Form) => void }>;

  /** The line under a node's name. */
  subline: (node: Node) => ReactNode;
  /** Columns between the link status and the hardware. */
  columns: DataColumn<Node>[];
  hardware: (node: Node) => ReactNode;
  rowHref?: (node: Node) => string;

  create: (form: Form) => Promise<DataResult<{ node: Node; installCommand: string }>>;
  update: (id: string, form: Form) => Promise<DataResult<Node>>;
  remove: (id: string) => Promise<{ error: string | null }>;
}
