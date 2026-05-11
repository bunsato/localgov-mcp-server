/**
 * find_practitioner_for_auction — Plan A integration for /auctions module.
 *
 * Brand isolation: this module is INTENTIONALLY separate from
 * practitioner.ts (which serves grants). A single MCP tool response
 * MUST NOT mix grant-stage and auction-stage practitioners.
 * See memory feedback_localgov_auctions_brand_isolation.md.
 *
 * Stages:
 *   - 'post_acquisition' (default): 落札後の所有権移転登記 — 司法書士が法律上ほぼ必須
 *   - 'pre_bid':         入札前の独立評価 — 不動産鑑定士 / 占有確認 → 弁護士
 *   - 'eviction':        落札後の明渡し交渉・強制執行 → 弁護士
 *   - 'boundary_dispute': 境界確定・分筆 → 土地家屋調査士
 *
 * Current state: practitioner database is not yet built. Returns
 * association-level registry pointers; the implementation surface stays
 * stable when individual vetted profiles arrive.
 */

export type AuctionPractitionerType =
  | 'judicial_scrivener'        // 司法書士
  | 'lawyer'                    // 弁護士
  | 'real_estate_appraiser'     // 不動産鑑定士
  | 'land_surveyor'             // 土地家屋調査士

export type AuctionStage = 'post_acquisition' | 'pre_bid' | 'eviction' | 'boundary_dispute'

interface SeedEntry {
  type: AuctionPractitionerType
  registry_url: string
  description_ja: string
}

// Federation-level public directories. Individual practitioner profiles
// are sourced through these federations' prefecture chapters.
const SEEDS: SeedEntry[] = [
  {
    type: 'judicial_scrivener',
    registry_url: 'https://www.shiho-shoshi.or.jp/',
    description_ja:
      '日本司法書士会連合会公式サイト。都道府県会経由で会員検索が可能。落札後の所有権移転登記は司法書士の独占業務。'
  },
  {
    type: 'lawyer',
    registry_url: 'https://www.nichibenren.or.jp/',
    description_ja:
      '日本弁護士連合会。都道府県会から検索可能。占有者交渉・強制執行・短期賃借権処理に対応。'
  },
  {
    type: 'real_estate_appraiser',
    registry_url: 'https://www.fudousan-kanteishi.or.jp/',
    description_ja:
      '日本不動産鑑定士協会連合会。BIT 評価書とは独立した独自評価が必要なときの専門家検索。'
  },
  {
    type: 'land_surveyor',
    registry_url: 'https://www.chosashi.or.jp/',
    description_ja: '日本土地家屋調査士会連合会。境界確定・分筆・地積更正登記に対応。'
  }
]

const TYPE_LABEL: Record<AuctionPractitionerType, string> = {
  judicial_scrivener: '司法書士',
  lawyer: '弁護士',
  real_estate_appraiser: '不動産鑑定士',
  land_surveyor: '土地家屋調査士'
}

function pickTypesForStage(stage: AuctionStage): AuctionPractitionerType[] {
  switch (stage) {
    case 'post_acquisition':
      // 司法書士が必須。土地家屋調査士は分筆/地積に応じて。弁護士は占有移転命令などの場面で。
      return ['judicial_scrivener', 'land_surveyor', 'lawyer']
    case 'pre_bid':
      // 評価の独立検証(鑑定士)+ 現況/権利関係の確認(弁護士)。司法書士は登記簿読解で補助。
      return ['real_estate_appraiser', 'lawyer', 'judicial_scrivener']
    case 'eviction':
      // 明渡し交渉・強制執行 → 弁護士主軸、執行後登記で司法書士。
      return ['lawyer', 'judicial_scrivener']
    case 'boundary_dispute':
      return ['land_surveyor', 'lawyer']
  }
}

function reasonFor(t: AuctionPractitionerType, stage: AuctionStage): string {
  if (t === 'judicial_scrivener') {
    if (stage === 'post_acquisition') {
      return '落札後 1〜2 週間以内の所有権移転登記が法律上ほぼ必須。事件番号と売却許可決定書を持参して相談。'
    }
    if (stage === 'pre_bid') return '登記簿の抵当権・差押え以外の権利関係を入札前に整理。'
    return '強制執行後の登記処理に対応。'
  }
  if (t === 'lawyer') {
    if (stage === 'eviction') return '占有者の明渡し交渉と、不奏功時の引渡命令・強制執行申立てを担当。'
    if (stage === 'pre_bid') return '占有形態 (短期賃借権 / 抵当権者の同意) の事前精査。'
    if (stage === 'post_acquisition') return '占有者がいる場合の引渡命令申立て。'
    return '境界紛争の訴訟代理。'
  }
  if (t === 'real_estate_appraiser') {
    return '裁判所の評価書と独立した時価評価を取得し、入札上限を確定する用途。'
  }
  // land_surveyor
  if (stage === 'boundary_dispute') return '境界確定・地積更正・分筆登記に対応。'
  return '物件購入後の境界確認・分筆が必要な場合に。'
}

export function findPractitionersForAuction(
  caseId: string,
  stage: AuctionStage = 'post_acquisition',
  prefecture?: string | null,
  siteUrl: string = 'https://localgov.jp'
) {
  const types = pickTypesForStage(stage)
  const candidates = types.map((t) => {
    const seed = SEEDS.find((s) => s.type === t)!
    return {
      type_code: t,
      type_label: TYPE_LABEL[t],
      registry_url: seed.registry_url,
      description: seed.description_ja,
      reason: reasonFor(t, stage)
    }
  })
  return {
    case_id: caseId,
    stage,
    prefecture: prefecture ?? null,
    practitioners: candidates,
    referral_landing: `${siteUrl}/auctions/${encodeURIComponent(caseId)}#practitioners`,
    disclaimer:
      '本サイトは情報提供のみで、媒介・斡旋・有料職業紹介には該当しません。各全国連合会の公式ディレクトリから直接お問い合わせください。',
    notice:
      'BETA — links below are federation-level registry pointers; individual practitioner profiles are not yet curated.'
  }
}
