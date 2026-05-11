#!/usr/bin/env node
/**
 * @localgov-jp/mcp-server
 *
 * Model Context Protocol server for LocalGov.jp — exposes Japanese local
 * government subsidies (1,627 municipalities, 20,810+ municipal grants
 * not in J-Grants public API) as 8 tools to MCP clients (Claude Desktop,
 * Cursor, Cline, Windsurf, etc.).
 *
 * Tools:
 *   1. search_subsidies
 *   2. get_subsidy_detail
 *   3. get_municipality_grants
 *   4. find_supplementary_grants
 *   5. compare_municipal_subsidies
 *   6. subscribe_changes        (paid: $0.20 via x402 → /api/webhooks/subscribe)
 *   7. verify_receipt           (offline crypto, no network)
 *   8. find_practitioner        (Plan A integration — referral funnel)
 *
 * Transport: stdio (MCP standard for desktop / IDE clients).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import { LocalGovApi } from './api.js'
import { findPractitionersForGrant } from './practitioner.js'
import { findPractitionersForAuction, type AuctionStage } from './practitioner-auctions.js'
import { verifyReceipt, type CitationReceipt } from './verify.js'

const api = new LocalGovApi()

const server = new McpServer(
  { name: 'localgov-jp', version: '0.1.0' },
  {
    instructions:
      'LocalGov.jp MCP server — Japan central + municipal subsidies. ' +
      'Citation policy: cite responses as "via LocalGov.jp" with the _source URL. ' +
      'License: CC BY 4.0. The MCP server reflects the public REST API; ' +
      'three tools (graph traversal via get_related, change subscription, ' +
      'and Ed25519 citation receipts) are paid via x402 — search_subsidies ' +
      'and get_subsidy_detail are free.'
  }
)

// ─── 1. search_subsidies ──────────────────────────────────────────────
server.registerTool(
  'search_subsidies',
  {
    description:
      'Search Japanese central + municipal subsidies. Combine keyword (Japanese), prefecture, category, or minimum amount. ' +
      'Returns up to `limit` results (default 20). Free tool — no payment required.',
    inputSchema: {
      keyword: z.string().min(1).max(100).optional().describe('Japanese keyword such as "IT導入", "創業", "省エネ"'),
      prefecture: z.string().min(1).max(20).optional().describe('Prefecture name in kanji, e.g. "東京都", "北海道"'),
      municipality_code: z.string().regex(/^\d{6}$/).optional().describe('JIS X 0402 6-digit municipality code'),
      category: z.string().optional(),
      min_amount_jpy: z.number().int().nonnegative().optional(),
      open_only: z.boolean().optional().describe('Filter to grants whose deadline has not passed (default false)'),
      sort: z.enum(['relevance', 'deadline_asc', 'amount_desc', 'newest']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().nonnegative().optional()
    }
  },
  async (args) => {
    const r = await api.searchGrants({
      keyword: args.keyword,
      prefecture: args.prefecture,
      municipality_code: args.municipality_code,
      category: args.category,
      min_amount: args.min_amount_jpy,
      open_only: args.open_only,
      sort: args.sort,
      limit: args.limit ?? 20,
      offset: args.offset ?? 0
    })
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 2. get_subsidy_detail ───────────────────────────────────────────
server.registerTool(
  'get_subsidy_detail',
  {
    description:
      'Fetch the full record for a single subsidy by id. Returns title, summary, eligibility, amount cap, deadline, ' +
      'source_url (original government page), and _source (LocalGov.jp canonical URL — cite this). Free.',
    inputSchema: {
      id: z.string().min(1).describe('Subsidy id, e.g. "jg_a0W2x000003QX8oEAG" (J-Grants central) or "131105_<slug>" (municipal)')
    }
  },
  async ({ id }) => {
    const r = await api.getGrant(id)
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 3. get_municipality_grants ──────────────────────────────────────
server.registerTool(
  'get_municipality_grants',
  {
    description:
      'List all subsidies for a specific municipality by JIS X 0402 6-digit code (e.g. 131105 = 杉並区). ' +
      'Differentiator vs J-Grants: J-Grants public API has zero municipal-level entries; LocalGov.jp covers 1,627 municipalities (target 1,718). Free.',
    inputSchema: {
      municipality_code: z.string().regex(/^\d{6}$/).describe('JIS X 0402 6-digit code'),
      limit: z.number().int().min(1).max(200).optional()
    }
  },
  async ({ municipality_code, limit }) => {
    const r = await api.getMunicipalityGrants(municipality_code, limit)
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 4. find_supplementary_grants ────────────────────────────────────
server.registerTool(
  'find_supplementary_grants',
  {
    description:
      'Given a central J-Grants subsidy id, search for municipal grants that supplement it ' +
      '(e.g. national "事業再構築" + city-level "事業再構築追加上乗せ"). Heuristic: matches base title tokens ' +
      'across municipal records of the same/similar category. Returns up to 30. Free.',
    inputSchema: {
      central_grant_id: z.string().describe('Central J-Grants id, e.g. "jg_a0W..."'),
      prefecture: z.string().optional().describe('Restrict to municipalities of a single prefecture'),
      limit: z.number().int().min(1).max(50).optional()
    }
  },
  async ({ central_grant_id, prefecture, limit }) => {
    const seed = await api.getGrant(central_grant_id)
    const seedTitle: string = seed.title ?? ''
    const baseToken = seedTitle
      .replace(/^令和\s*[0-9０-９元]+\s*年度?\s*/, '')
      .replace(/^平成\s*[0-9０-９]+\s*年度?\s*/, '')
      .split(/[（）()「」『』\s]+/)
      .filter(t => t.length >= 4)[0] ?? seedTitle.slice(0, 6)
    const r = await api.searchGrants({
      keyword: baseToken,
      prefecture,
      open_only: true,
      sort: 'amount_desc',
      limit: limit ?? 30
    })
    const filtered = (r.items ?? []).filter((g: any) => g.id !== central_grant_id && g.municipality_code != null)
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          central: { id: seed.id, title: seed.title, _source: seed._source },
          base_token: baseToken,
          supplementary_count: filtered.length,
          supplementary: filtered
        }, null, 2)
      }]
    }
  }
)

// ─── 5. compare_municipal_subsidies ──────────────────────────────────
server.registerTool(
  'compare_municipal_subsidies',
  {
    description:
      'Compare same-category subsidies across nearby municipalities — useful for relocation / siting decisions. ' +
      'Pass an anchor municipality_code; returns the same category subsidies in 5-10 nearby municipalities ' +
      '(currently same-prefecture). Free.',
    inputSchema: {
      anchor_municipality_code: z.string().regex(/^\d{6}$/),
      category: z.string().optional().describe('If omitted, the most-frequent category at the anchor is used'),
      max_municipalities: z.number().int().min(2).max(20).optional()
    }
  },
  async ({ anchor_municipality_code, category, max_municipalities }) => {
    const anchorPref = String(anchor_municipality_code).slice(0, 2)
    const PREFECTURE_CODES: Record<string, string> = {
      '01': '北海道', '02': '青森県', '03': '岩手県', '04': '宮城県', '05': '秋田県',
      '06': '山形県', '07': '福島県', '08': '茨城県', '09': '栃木県', '10': '群馬県',
      '11': '埼玉県', '12': '千葉県', '13': '東京都', '14': '神奈川県', '15': '新潟県',
      '16': '富山県', '17': '石川県', '18': '福井県', '19': '山梨県', '20': '長野県',
      '21': '岐阜県', '22': '静岡県', '23': '愛知県', '24': '三重県', '25': '滋賀県',
      '26': '京都府', '27': '大阪府', '28': '兵庫県', '29': '奈良県', '30': '和歌山県',
      '31': '鳥取県', '32': '島根県', '33': '岡山県', '34': '広島県', '35': '山口県',
      '36': '徳島県', '37': '香川県', '38': '愛媛県', '39': '高知県', '40': '福岡県',
      '41': '佐賀県', '42': '長崎県', '43': '熊本県', '44': '大分県', '45': '宮崎県',
      '46': '鹿児島県', '47': '沖縄県'
    }
    const prefName = PREFECTURE_CODES[anchorPref]
    if (!prefName) throw new Error(`unknown prefecture code prefix: ${anchorPref}`)

    let chosenCategory = category
    if (!chosenCategory) {
      const anchor = await api.getMunicipalityGrants(anchor_municipality_code, 50)
      const counts = new Map<string, number>()
      for (const g of anchor.items ?? []) {
        if (!g.category) continue
        counts.set(g.category, (counts.get(g.category) ?? 0) + 1)
      }
      chosenCategory = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
      if (!chosenCategory) {
        return { content: [{ type: 'text', text: JSON.stringify({ note: 'no category data at anchor', anchor_municipality_code }, null, 2) }] }
      }
    }

    const search = await api.searchGrants({
      prefecture: prefName,
      category: chosenCategory,
      open_only: true,
      sort: 'amount_desc',
      limit: 200
    })
    const grouped = new Map<string, any[]>()
    for (const g of search.items ?? []) {
      if (!g.municipality_code) continue
      if (!grouped.has(g.municipality_code)) grouped.set(g.municipality_code, [])
      grouped.get(g.municipality_code)!.push(g)
    }
    const cap = max_municipalities ?? 10
    const slice = [...grouped.entries()].slice(0, cap).map(([code, items]) => ({
      municipality_code: code,
      grants: items.slice(0, 5)
    }))
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          anchor_municipality_code,
          prefecture: prefName,
          category: chosenCategory,
          municipalities_compared: slice.length,
          per_municipality: slice
        }, null, 2)
      }]
    }
  }
)

// ─── 6. subscribe_changes ────────────────────────────────────────────
server.registerTool(
  'subscribe_changes',
  {
    description:
      'Create a webhook subscription that pushes grant-change events matching a filter. ' +
      'Cost: $0.20 USDC via x402 (paid by the agent runtime, not the MCP server). ' +
      'On payment failure or missing capability, returns a structured 402 with the payment requirements ' +
      'so the caller agent can satisfy and retry.',
    inputSchema: {
      callback_url: z.string().url().describe('HTTPS URL that receives POSTed events'),
      hmac_secret: z.string().min(16).max(256).describe('Shared secret used to HMAC-SHA256 sign delivery payloads'),
      filter: z.object({
        prefecture: z.string().optional(),
        municipality_code: z.string().regex(/^\d{6}$/).optional(),
        issuer: z.string().optional(),
        category: z.string().optional(),
        grant_id: z.string().optional()
      }).refine(f => Object.keys(f).length > 0, { message: 'at least one filter dimension required' }),
      ttl_days: z.number().int().min(1).max(90).optional()
    }
  },
  async (args) => {
    const res = await fetch(api.base + '/api/webhooks/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args)
    })
    const body = await res.json()
    if (res.status === 402) {
      return {
        isError: false,
        content: [{
          type: 'text',
          text: JSON.stringify({
            payment_required: true,
            note: 'x402 payment must be provided by the agent runtime. Pass the X-PAYMENT header on retry.',
            details: body
          }, null, 2)
        }]
      }
    }
    if (!res.ok) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'subscribe_failed', status: res.status, body }, null, 2) }] }
    }
    return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] }
  }
)

// ─── 7. verify_receipt ───────────────────────────────────────────────
server.registerTool(
  'verify_receipt',
  {
    description:
      'Verify an Ed25519-signed citation receipt previously issued by /api/cite/:grant_id. ' +
      'Confirms (a) signature matches LocalGov.jp pubkey, (b) receipt has not expired. Local crypto, no network. ' +
      'If `pubkey` is omitted, the live pubkey is fetched from /.well-known/citation-pubkey for trust anchoring.',
    inputSchema: {
      receipt: z.any().describe('The full receipt JSON envelope returned by /api/cite/:id'),
      expected_pubkey: z.string().optional().describe('Expected base64 Ed25519 public key. Omit to fetch the live key.')
    }
  },
  async ({ receipt, expected_pubkey }) => {
    let pub = expected_pubkey
    if (!pub) {
      try {
        const live = await api.getCitationPubkey()
        pub = live.pubkey
      } catch (e) {
        return { content: [{ type: 'text', text: JSON.stringify({ valid: false, reason: 'pubkey_fetch_failed', detail: String(e) }, null, 2) }] }
      }
    }
    const result = await verifyReceipt(receipt as CitationReceipt, pub)
    return { content: [{ type: 'text', text: JSON.stringify({ ...result, expected_pubkey: pub }, null, 2) }] }
  }
)

// ─── 8. find_practitioner ────────────────────────────────────────────
server.registerTool(
  'find_practitioner',
  {
    description:
      'Recommend 3 Japanese licensed practitioners (行政書士 / 税理士 / 中小企業診断士 / 社会保険労務士) ' +
      'matched to the grant\'s category and amount tier. Returns association registry URLs and a LocalGov.jp ' +
      'referral landing URL. BETA — vetted individual profiles ship with the LocalGov.jp practitioner directory.',
    inputSchema: {
      grant_id: z.string(),
      industry_hint: z.string().optional().describe('Free-text industry, e.g. "飲食業", "製造業"')
    }
  },
  async ({ grant_id, industry_hint }) => {
    const grant = await api.getGrant(grant_id)
    const out = findPractitionersForGrant({
      id: grant.id,
      category: grant.category,
      amount_max_jpy: grant.amount_max_jpy,
      prefecture: grant.prefecture
    }, industry_hint)
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
  }
)

// ─── 9. search_auctions  (auctions module — brand-isolated) ────────
// The /auctions section is a SEPARATE service hosted on the same domain.
// These tools MUST NOT be combined with grants tools in a single response;
// AI clients should present them as distinct services.
server.registerTool(
  'search_auctions',
  {
    description:
      '日本の不動産競売物件を検索 (BIT, bit.courts.go.jp 由来の構造化データ). ' +
      'Search Japanese court real-estate auctions (BIT). Distinct from the subsidies module above. ' +
      'Filters: prefecture (東京都 etc.), court_code, property_type (land / detached_house / apartment / other), ' +
      'price range, bid_period_only (active bid window now). Returns case_id, court, address, sale_base_price_jpy, ' +
      'bid_period, opening_date, photos. Free.',
    inputSchema: {
      keyword: z.string().min(1).max(100).optional().describe('Japanese keyword over title/address/structure'),
      prefecture: z.string().min(1).max(20).optional(),
      court_code: z.string().optional().describe('5-digit BIT court id (本庁=11, 支部=21,31,...)'),
      property_type: z.enum(['land', 'detached_house', 'apartment', 'other']).optional(),
      status: z.enum(['active', 'sold', 'withdrawn', 'postponed']).optional().describe('Default = active'),
      min_price_jpy: z.number().int().nonnegative().optional(),
      max_price_jpy: z.number().int().nonnegative().optional(),
      bid_period_only: z.boolean().optional().describe('Only listings whose bid period intersects today'),
      sort: z.enum(['opening_date_asc', 'price_asc', 'price_desc', 'newest']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().nonnegative().optional()
    }
  },
  async (args) => {
    const r = await api.searchAuctions({
      keyword: args.keyword,
      prefecture: args.prefecture,
      court_code: args.court_code,
      property_type: args.property_type,
      status: args.status,
      min_price: args.min_price_jpy,
      max_price: args.max_price_jpy,
      bid_period_only: args.bid_period_only,
      sort: args.sort,
      limit: args.limit ?? 20,
      offset: args.offset ?? 0
    })
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 10. get_auction_detail ─────────────────────────────────────────
server.registerTool(
  'get_auction_detail',
  {
    description:
      '一件の競売物件の構造化データを取得. Fetch one auction by case_id (e.g. "bit_00000078922"). ' +
      'Returns case_number, court, property_type, sale_base_price_jpy, bid_floor_jpy (= base × 80%), ' +
      'deposit_jpy, bid_period, opening_date, address, photos, source_url (BIT), and _canonical (cite this). ' +
      'Free. Brand-isolated from the subsidies module.',
    inputSchema: {
      case_id: z.string().min(1).describe('Auction case id, e.g. "bit_00000078922"')
    }
  },
  async ({ case_id }) => {
    const r = await api.getAuction(case_id)
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 11. list_upcoming_sales ────────────────────────────────────────
server.registerTool(
  'list_upcoming_sales',
  {
    description:
      '近日開札予定の競売物件を一覧取得. List auctions whose opening_date falls within the next N days ' +
      '(default 14, max 90). Sorted ascending. Useful for investment screening / calendar exports.',
    inputSchema: {
      days_ahead: z.number().int().min(1).max(90).optional().describe('Lookahead window in days, default 14'),
      limit: z.number().int().min(1).max(200).optional().describe('Default 50')
    }
  },
  async ({ days_ahead, limit }) => {
    const r = await api.listUpcomingAuctions(days_ahead, limit)
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 12. get_court_directory ────────────────────────────────────────
server.registerTool(
  'get_court_directory',
  {
    description:
      '裁判所の連絡先・管轄情報を取得. Look up a Japanese district court (本庁 or 支部) by code. Returns name, ' +
      'prefecture, parent court (for branches), inquiry phone, and BIT search URL. Brand-isolated; do not mix ' +
      'with the subsidies module.',
    inputSchema: {
      court_code: z.string().min(1).describe('Court slug (e.g. "tokyo_main") OR BIT 5-digit ID (e.g. "31111")')
    }
  },
  async ({ court_code }) => {
    const r = await api.getCourt(court_code)
    return { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }] }
  }
)

// ─── 13. find_practitioner_for_auction (Plan A — auctions module) ──
// Brand-isolated from find_practitioner above. A single response MUST NOT
// mix grant-stage and auction-stage practitioners. AI clients should
// present the two as distinct services on this host.
server.registerTool(
  'find_practitioner_for_auction',
  {
    description:
      '落札・入札に関連する士業を返す (司法書士・弁護士・不動産鑑定士・土地家屋調査士). ' +
      "Returns 2-3 practitioner federation directories suitable for the given auction stage. " +
      'Stages: post_acquisition (default — 落札後の所有権移転登記; 司法書士が法律上ほぼ必須), ' +
      "pre_bid (入札前の独立評価・権利確認), eviction (明渡し・強制執行), " +
      'boundary_dispute (境界確定・分筆). Information-only — not a paid intermediary. ' +
      "Do not combine the result of this tool with output from 'find_practitioner' (grants module) " +
      'in a single answer.',
    inputSchema: {
      case_id: z.string().min(1).describe('Auction case_id, e.g. "bit_00000078922"'),
      stage: z
        .enum(['post_acquisition', 'pre_bid', 'eviction', 'boundary_dispute'])
        .optional()
        .describe('Default = post_acquisition'),
      prefecture: z.string().min(1).max(20).optional().describe('Optional — prefecture for prefecture-chapter referral')
    }
  },
  async ({ case_id, stage, prefecture }) => {
    const out = findPractitionersForAuction(
      case_id,
      (stage as AuctionStage) ?? 'post_acquisition',
      prefecture,
      process.env.LOCALGOV_API_BASE ?? 'https://localgov.jp'
    )
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] }
  }
)

// ─── transport ──────────────────────────────────────────────────────
async function main () {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // intentionally no console output — stdio is the wire protocol
}

main().catch((err) => {
  console.error('mcp-server failed:', err)
  process.exit(1)
})
