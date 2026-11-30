/** ذاكرة صور الموظفين في المتصفح (روابط blob)، تُفرغ عند الخروج حتى لا يرى المستخدم التالي صورًا جُلبت بصلاحيات غيره */
const store = globalThis as { __hrPhotos?: Map<string, Promise<string | null>> };

export const photoCache = () => (store.__hrPhotos ??= new Map());

export function resetPhotos() {
  const m = store.__hrPhotos;
  if (!m) return;
  for (const p of m.values()) void p.then((u) => u && URL.revokeObjectURL(u));
  m.clear();
}
