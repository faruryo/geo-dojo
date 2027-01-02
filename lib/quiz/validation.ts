import { db } from '@/lib/db';
import { municipalityMaster } from '@/lib/db/schema';

export interface CanonicalMunicipality {
  name: string;
  prefecture: string;
}

// Lazy-loaded municipality validation map (loaded once, reused across warm invocations).
// NOTE: 以前は public/municipalities.json を fs で読んでいたが、Vercel の serverless
// 関数バンドル(/var/task)に public/ の静的アセットは含まれず ENOENT で全保存が 500 に
// なっていた。DB の municipality_master（クライアントの出題元と同一の信頼できる情報源）を
// 参照することで実行時のファイル依存を排除する（教訓 / PR #12）。
let _canonicalMap: Map<string, CanonicalMunicipality> | null = null;

export async function getCanonicalMunicipalityMap(): Promise<Map<string, CanonicalMunicipality>> {
  if (_canonicalMap) return _canonicalMap;
  const rows = await db
    .select({
      code: municipalityMaster.code,
      name: municipalityMaster.name,
      prefecture: municipalityMaster.prefecture,
    })
    .from(municipalityMaster);
  _canonicalMap = new Map(
    rows.map((m) => [m.code, { name: m.name, prefecture: m.prefecture }]),
  );
  return _canonicalMap;
}

export async function getValidCodes(): Promise<Set<string>> {
  return new Set((await getCanonicalMunicipalityMap()).keys());
}
