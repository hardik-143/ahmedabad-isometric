import { Building } from './urban.js';

export const referenceFrontages = Object.freeze({
  PolEnclosed: 26, PolGallery: 31, PolShutters: 36, PolDoor: 30, PolGround: 34, PolEaves: 54,
  PolShop: 22, DisplayShop: 28, SnackShop: 22, ServiceShutter: 32,
  ApartmentPortal: 32, SteelLoggia: 42, CourtWall: 45, CourtEntry: 26, CourtCabin: 12,
});

export const facadeFinishes = Object.freeze({
  // Approval depends on real widths and heights, not inferred parcels.
  warmTeak: [.91, .83, .73],
  mutedCedar: [.98, .91, .80],
  paleTimber: [1.06, 1.01, .91],
  lime: [1, .945, .90],
  weatheredLime: [.87, .86, .79],
  blueLime: [.89, .94, .98],
});

const domestic = new Set([Building.house, Building.apartment, Building.tower, Building.hotel]);
const trade = new Set([Building.shop, Building.commercial, Building.shopping]);

export function frontageProfile({ old, arch, cls, curb, sidewalk, mixed, length, setback, seed }) {
  if (old) return 'historic';
  if (arch === Building.industrial) return 'industrial';
  if (arch === Building.institutional) return 'civic';
  if (cls >= 6 || curb > 11) return 'arterial';
  if (trade.has(arch) || arch === Building.office) return 'commercial';
  if (domestic.has(arch) && setback >= 6 && length >= 7 && cls <= 4) return 'setback';
  if (mixed && domestic.has(arch) && sidewalk >= .55 && cls >= 1 && cls <= 3 && seed > .30) return 'mixed';
  return 'residential';
}

export function frontageComposition({ profile, bays, floors, seed }) {
  const principal = seed < .33 ? 0 : seed > .72 ? bays - 1 : Math.floor(bays / 2);
  if (profile === 'historic') {
    const timber = ['PolEnclosed','PolGallery','PolShutters'][Math.floor(seed * 3)];
    const finish = [facadeFinishes.warmTeak,facadeFinishes.mutedCedar,facadeFinishes.paleTimber][Math.floor(seed * 3)];
    return {
      principal, finish, upper: timber, shop: bays >= 2 && seed > .44,
      yOffset: seed < .28 ? .08 : 0,
      roof: floors < 5 && seed > .27,
    };
  }
  const mixed = profile === 'mixed';
  return {
    principal, mixed, upper: 'SteelLoggia',
    alternating: bays >= 3 && seed > .47,
    shop: ['mixed','commercial'].includes(profile),
    finish: [facadeFinishes.weatheredLime,facadeFinishes.lime,facadeFinishes.blueLime][Math.floor(seed * 3)],
  };
}

export function shopFront(v) {
  return v < .38 ? 'ServiceShutter' : v < .73 ? 'DisplayShop' : 'SnackShop';
}
