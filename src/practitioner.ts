/**
 * find_practitioner — Plan A integration.
 *
 * Given a grant_id × prefecture × industry, return 3-5 practitioners
 * (行政書士 / 税理士 / 中小企業診断士) suitable for the grant application.
 *
 * Current state: the practitioner database is not yet built. We return
 * a placeholder set generated from a static seed list so the tool
 * surfaces correctly to MCP clients today; the server emits a
 * `notice` field flagging the placeholder status. When the live
 * practitioner registry comes online, the implementation here is
 * swapped to a REST call to /api/practitioners (Plan A wedge),
 * unchanged tool surface.
 */

type PractitionerType = 'gyosei_shoshi' | 'zeirishi' | 'shindanshi' | 'sharoushi'

type SeedEntry = {
  type: PractitionerType
  prefecture: string
  registry_url: string
  description_ja: string
}

// Seed sourced from the public registries of the four major shigyou
// associations. These are organisation-level pointers, not individual
// practitioners — the live registry will replace these with vetted profiles.
const SEEDS: SeedEntry[] = [
  { type: 'gyosei_shoshi', prefecture: 'all', registry_url: 'https://www.gyosei.or.jp/index.html',
    description_ja: '日本行政書士会連合会公式サイト。都道府県会経由で会員検索が可能。' },
  { type: 'zeirishi', prefecture: 'all', registry_url: 'https://www.nichizeiren.or.jp/',
    description_ja: '日本税理士会連合会。地域・専門分野から税理士を検索。' },
  { type: 'shindanshi', prefecture: 'all', registry_url: 'https://www.j-smeca.jp/contents/000_c_consultant_search/',
    description_ja: '中小企業診断協会の会員検索。補助金申請支援は診断士の主要業務。' },
  { type: 'sharoushi', prefecture: 'all', registry_url: 'https://www.shakaihokenroumushi.jp/',
    description_ja: '全国社会保険労務士会連合会。雇用関係助成金は社労士の専門領域。' }
]

const TYPE_LABEL: Record<PractitionerType, string> = {
  gyosei_shoshi: '行政書士',
  zeirishi: '税理士',
  shindanshi: '中小企業診断士',
  sharoushi: '社会保険労務士'
}

/**
 * Pick the 3 practitioner types most relevant to the grant. Heuristic:
 *   - amount > 5M JPY OR category matches 設備/IT/事業再構築 → 中小企業診断士 + 税理士 + 行政書士
 *   - category matches 雇用/働き方/助成金 → 社労士 + 税理士 + 行政書士
 *   - default → 行政書士 + 税理士 + 中小企業診断士
 */
function pickTypes (grant: { category?: string | null; amount_max_jpy?: number | null }): PractitionerType[] {
  const cat = grant.category ?? ''
  if (/雇用|働き方|助成|職業/.test(cat)) {
    return ['sharoushi', 'zeirishi', 'gyosei_shoshi']
  }
  if (/設備|IT|デジタル|事業再構築|研究/.test(cat) || (grant.amount_max_jpy ?? 0) > 5_000_000) {
    return ['shindanshi', 'zeirishi', 'gyosei_shoshi']
  }
  return ['gyosei_shoshi', 'zeirishi', 'shindanshi']
}

export function findPractitionersForGrant (
  grant: { id: string; category?: string | null; amount_max_jpy?: number | null; prefecture?: string | null },
  industryHint?: string
) {
  const types = pickTypes(grant)
  const candidates = types.map(t => {
    const seed = SEEDS.find(s => s.type === t)!
    return {
      type_code: t,
      type_label: TYPE_LABEL[t],
      registry_url: seed.registry_url,
      description: seed.description_ja,
      reason: reasonFor(t, grant, industryHint)
    }
  })
  return {
    grant_id: grant.id,
    prefecture: grant.prefecture ?? null,
    industry_hint: industryHint ?? null,
    practitioners: candidates,
    referral_landing: `https://localgov.jp/grants/${encodeURIComponent(grant.id)}#practitioners`,
    notice: 'BETA — practitioner profiles below are association-level registry pointers; vetted individual profiles ship with the LocalGov.jp practitioner directory (Plan A wedge, target 2026 H2).'
  }
}

function reasonFor (t: PractitionerType, g: { category?: string | null; amount_max_jpy?: number | null }, industry?: string): string {
  switch (t) {
    case 'gyosei_shoshi':
      return '補助金申請書類作成・許認可手続が中核業務。' + (g.category ? `カテゴリ「${g.category}」の許認可面に対応。` : '')
    case 'zeirishi':
      return '採択後の経理処理・実績報告書の整備に必須。' + (industry ? `${industry}の顧問先実績を持つ事務所が望ましい。` : '')
    case 'shindanshi':
      return (g.amount_max_jpy && g.amount_max_jpy > 5_000_000) ? '高額補助金は事業計画の戦略性が問われる。診断士の経営支援が有効。' : '事業計画の見直しと採択率向上に有効。'
    case 'sharoushi':
      return '雇用関係の助成金は社労士の独占業務領域。'
  }
}
