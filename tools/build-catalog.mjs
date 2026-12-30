// Builds the @card-wars/content catalog from content/: per-card JSON / index.json -> cards.json / heroes.json.
// Run: node tools/build-catalog.mjs (or pnpm --filter @card-wars/content generate).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const contentDir = join(root, 'content');
const outDir = join(root, 'packages/content/src/generated');

const LAND_TYPES = new Set(['corn', 'blue', 'good', 'ice', 'sand', 'swamp', 'rainbow', 'lava']);
const CARD_TYPES = new Set(['creature', 'building', 'spell', 'companion']);

const LAND_MAP = {
  swamp: 'swamp',
  corn: 'corn',
  blue: 'blue',
  nice: 'good',
  good: 'good',
  rainbow: 'rainbow',
  sand: 'sand',
  sandy: 'sand',
  ice: 'ice',
  icy: 'ice',
  lava: 'lava',
  ghost: 'lava',
};

const TYPE_MAP = {
  creature: 'creature',
  spell: 'spell',
  building: 'building',
  teamwork: 'companion',
  companion: 'companion',
};

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function fail(message) {
  console.error(`build-catalog: ${message}`);
  process.exit(1);
}

const indexData = readJson(join(contentDir, 'index.json'));

const rawCards = indexData.filter((x) => x.kind === 'card');
const rawHeroes = indexData.filter((x) => x.kind === 'hero');
const rawLands = indexData.filter((x) => x.kind === 'land');

const cards = rawCards
  .map((card) => {
    const type = TYPE_MAP[card.typeCategory];
    if (!type || !CARD_TYPES.has(type)) fail(`unknown typeCategory ${card.typeCategory} (${card.id})`);

    const landType = LAND_MAP[card.landType];
    if (!landType || !LAND_TYPES.has(landType)) fail(`unknown landType ${card.landType} (${card.id})`);

    if (!Number.isInteger(card.cost) || card.cost < 0) fail(`bad cost (${card.id})`);

    const record = {
      id: card.id,
      name: card.name,
      type,
      cost: card.cost,
      landType,
      image: card.image,
    };

    if (type === 'creature') {
      record.attack = typeof card.attack === 'number' ? card.attack : 0;
      record.defense = typeof card.defense === 'number' ? card.defense : 0;
    } else if (type === 'building' && typeof card.defense === 'number') {
      record.defense = card.defense;
    }

    if (card.description) record.description = card.description;
    if (card.abilities && card.abilities.length) record.abilities = card.abilities;
    if (card.set_code || card.deckSet) record.deckSet = card.set_code || card.deckSet;
    if (card.rumble !== undefined) {
      record.rumble = Boolean(card.rumble);
    } else if (card.description && /грохот/i.test(card.description)) {
      record.rumble = true;
    }
    if (card.absorb !== undefined) {
      record.absorb = Boolean(card.absorb);
    } else if (type === 'creature' && card.description && /^поглощение(?:\s|$)/i.test(card.description.trim())) {
      record.absorb = true;
    }
    if (card.coOccupant) {
      record.coOccupant = true;
    }

    return record;
  })
  .sort((a, b) => a.id.localeCompare(b.id));

const heroes = rawHeroes
  .map((hero) => {
    const record = {
      id: hero.id,
      name: hero.name,
      image: hero.image,
      text: hero.description || '',
    };
    if (hero.ability) record.ability = hero.ability;
    if (hero.abilities && hero.abilities.length) record.abilities = hero.abilities;
    if (hero.wordSetup) record.wordSetup = hero.wordSetup;
    if (hero.deckRules) record.deckRules = hero.deckRules;
    return record;
  })
  .sort((a, b) => a.id.localeCompare(b.id));

const lands = rawLands
  .map((land) => {
    const landType = LAND_MAP[land.landType];
    if (!landType || !LAND_TYPES.has(landType) || landType === 'rainbow') {
      fail(`unknown landType ${land.landType} (${land.id})`);
    }
    return {
      id: land.id,
      name: land.name,
      landType,
      image: land.image,
    };
  })
  .sort((a, b) => a.id.localeCompare(b.id));

const cardIds = new Set(cards.map((c) => c.id));
if (cardIds.size !== cards.length) fail(`duplicate card ids: ${cards.length - cardIds.size}`);

// Validate AbilitySpecs and referenced cardIds across cards & heroes
function validateAbilitySpec(ownerId, ab) {
  if (!ab.effect && !ab.mechanic && !(ab.kind === 'passive' && Array.isArray(ab.conditions) && ab.conditions.length > 0)) {
    fail(`${ab.kind} ability missing both effect and mechanic (${ownerId})`);
  }
  const checkEffect = (eff) => {
    if (!eff || typeof eff !== 'object') return;
    if (Array.isArray(eff)) {
      for (const step of eff) checkEffect(step);
      return;
    }
    if (eff.op === 'damage_redirect' && !eff.from) {
      fail(`damage_redirect missing 'from' (${ownerId})`);
    }
    for (const key of ['match', 'filter']) {
      const ids = eff[key]?.cardIds;
      if (Array.isArray(ids)) {
        for (const refId of ids) {
          if (!cardIds.has(refId)) fail(`unknown cardId '${refId}' in ${ownerId}`);
        }
      }
    }
    for (const v of Object.values(eff)) {
      if (v && typeof v === 'object') checkEffect(v);
    }
  };
  if (ab.effect) checkEffect(ab.effect);
  if (ab.params?.alleyCardId && !cardIds.has(ab.params.alleyCardId)) {
    fail(`unknown alleyCardId '${ab.params.alleyCardId}' in ${ownerId}`);
  }
}

for (const card of cards) {
  for (const ab of card.abilities ?? []) validateAbilitySpec(card.id, ab);
}
for (const hero of heroes) {
  if (hero.ability) validateAbilitySpec(hero.id, hero.ability);
  for (const ab of hero.abilities ?? []) validateAbilitySpec(hero.id, ab);
}

const heroIds = new Set(heroes.map((h) => h.id));
if (heroIds.size !== heroes.length) fail(`duplicate hero ids: ${heroes.length - heroIds.size}`);

const landIds = new Set(lands.map((l) => l.id));
if (landIds.size !== lands.length) fail(`duplicate land ids: ${lands.length - landIds.size}`);

const cardsJson = `${JSON.stringify(cards, null, 2)}\n`;
const heroesJson = `${JSON.stringify(heroes, null, 2)}\n`;
const landsJson = `${JSON.stringify(lands, null, 2)}\n`;

if (process.argv.includes('--check')) {
  const outputs = [
    ['cards.json', cardsJson],
    ['heroes.json', heroesJson],
    ['lands.json', landsJson],
  ];
  let stale = false;
  for (const [name, expected] of outputs) {
    const filePath = join(outDir, name);
    if (!existsSync(filePath)) {
      console.error(`build-catalog --check: missing ${filePath}`);
      stale = true;
      continue;
    }
    const actual = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
    if (actual !== expected.replace(/\r\n/g, '\n')) {
      console.error(`build-catalog --check: stale ${filePath} (run pnpm --filter @card-wars/content generate)`);
      stale = true;
    }
  }
  if (stale) process.exit(1);
  console.log(`Catalog check passed: ${cards.length} cards, ${heroes.length} heroes, ${lands.length} lands.`);
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'cards.json'), cardsJson);
writeFileSync(join(outDir, 'heroes.json'), heroesJson);
writeFileSync(join(outDir, 'lands.json'), landsJson);

const stats = {};
for (const card of cards) stats[card.type] = (stats[card.type] ?? 0) + 1;
console.log(`Generated cards: ${cards.length}`, stats);
console.log(`Generated heroes: ${heroes.length}`);
console.log(`Generated lands: ${lands.length}`);

const withMechanics = cards.filter((c) => c.abilities?.length).length;
console.log(`Mechanics: cards ${withMechanics}/${cards.length} structured, heroes ${heroes.filter((h) => h.ability || h.abilities?.length).length}/${heroes.length}`);

if (process.argv.includes('--sync')) {
  const sameJson = (filePath, nextObj) => {
    if (!existsSync(filePath)) return false;
    try {
      return JSON.stringify(JSON.parse(readFileSync(filePath, 'utf8'))) === JSON.stringify(nextObj);
    } catch {
      return false;
    }
  };
  writeFileSync(join(contentDir, 'index.min.json'), JSON.stringify(indexData));
  let syncedHeroes = 0;
  for (const hero of rawHeroes) {
    const heroPath = join(contentDir, 'heroes', `${hero.id}.json`);
    if (!sameJson(heroPath, hero)) {
      writeFileSync(heroPath, JSON.stringify(hero, null, 2));
      syncedHeroes++;
    }
  }
  let syncedCards = 0;
  for (const card of rawCards) {
    const rel = card.image?.replace(/^\/content\//, '').replace(/\.webp$/, '.json');
    if (!rel) fail(`missing image path for ${card.id}`);
    const cardPath = join(contentDir, rel);
    if (!existsSync(cardPath)) fail(`missing per-card JSON ${cardPath}`);
    if (!sameJson(cardPath, card)) {
      writeFileSync(cardPath, JSON.stringify(card, null, 2));
      syncedCards++;
    }
  }
  console.log(`Synced index.min.json, ${syncedHeroes}/${rawHeroes.length} heroes, and ${syncedCards}/${rawCards.length} cards.`);
}
