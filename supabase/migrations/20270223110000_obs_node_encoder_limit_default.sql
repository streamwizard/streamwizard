-- A new OBS node starts with the encoder limit of a consumer NVIDIA card: 8
-- sessions at once. Raise it, or set it to null (no limit), on a node whose
-- card has no such cap (Quadro, RTX A). Existing nodes keep what they have.
ALTER TABLE public.obs_nodes ALTER COLUMN max_encoder_sessions SET DEFAULT 8;
