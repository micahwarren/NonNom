// Meal photos in a private Supabase Storage bucket. Object paths are unchanged from the old backend
// ("nomnom/uploads/<user id>/<uuid>.jpg") and are stored in food_logs.image_path / ai_usage.meta.image_path.
import { env, supabaseAdmin } from "./core";

const bucket = () => env("SUPABASE_STORAGE_BUCKET", "meal-photos");

export let putObject = async (path: string, data: Uint8Array, contentType: string): Promise<void> => {
  const { error } = await supabaseAdmin().storage.from(bucket()).upload(path, data, { contentType, upsert: true });
  if (error) throw new Error(`storage upload failed: ${error.message}`);
};
export let getObject = async (path: string): Promise<{ data: Uint8Array; contentType: string }> => {
  const { data, error } = await supabaseAdmin().storage.from(bucket()).download(path);
  if (error || !data) throw new Error(`storage download failed: ${error?.message ?? "missing"}`);
  return { data: new Uint8Array(await data.arrayBuffer()), contentType: data.type || "image/jpeg" };
};
export let removeObjects = async (paths: string[]): Promise<void> => {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await supabaseAdmin().storage.from(bucket()).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`storage remove failed: ${error.message}`);
  }
};
/** Every object path under a folder prefix ("nomnom/uploads/<id>/"). */
export let listObjects = async (prefix: string): Promise<string[]> => {
  const folder = prefix.replace(/\/+$/, "");
  const out: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabaseAdmin().storage.from(bucket()).list(folder, { limit: 1000, offset });
    if (error) throw new Error(`storage list failed: ${error.message}`);
    for (const o of data ?? []) if (o.id) out.push(`${folder}/${o.name}`); // folders have no id
    if (!data || data.length < 1000) return out;
  }
};
export function setStorageForTests(s: { putObject?: typeof putObject; getObject?: typeof getObject; removeObjects?: typeof removeObjects; listObjects?: typeof listObjects }) {
  if (s.listObjects) listObjects = s.listObjects;
  if (s.putObject) putObject = s.putObject;
  if (s.getObject) getObject = s.getObject;
  if (s.removeObjects) removeObjects = s.removeObjects;
}
