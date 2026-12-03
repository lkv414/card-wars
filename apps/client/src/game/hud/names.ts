import { catalog } from '@card-wars/content';

export function heroNameOf(heroId: string): string {
  return catalog.getHero(heroId)?.name ?? heroId;
}

export function heroImageOf(heroId: string): string | undefined {
  return catalog.getHero(heroId)?.image;
}
