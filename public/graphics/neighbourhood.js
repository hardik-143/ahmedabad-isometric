// The survey supplies role clues, height and the wall itself. These street elevations
// are representative Ahmedabad designs. The family index also selects its baked bay.
export function upperBay(arch, old, seed, bay) {
  if (old) return seed < .35 && bay % 3 === 1 ? 'BazaarArch' : 'TimberOriel';
  switch (arch) {
    case 1: return 'BungalowBay';
    case 2: return seed < .38 ? 'Loggia' : seed < .72 ? 'SplitBalcony' : 'BrickBay';
    case 3: return bay % 4 === 0 ? 'StairScreen' : 'SplitBalcony';
    case 4: return 'OfficeFins';
    case 5: return bay % 2 ? 'Sunbreak' : 'OfficeFins';
    case 7: return 'TowerBalcony';
    case 8: return bay % 3 === 0 ? 'StairScreen' : 'TowerBalcony';
    case 9: return 'MillBay';
    case 11: return bay % 4 === 3 ? 'StairScreen' : 'InstitutionPorch';
    default: return 'Sunbreak';
  }
}
export function groundBay(arch, bay, count) {
  if (arch === 9) return 'MillBay';
  if (arch === 11) return 'InstitutionPorch';
  if (bay === Math.floor(count / 2)) return 'SocietyGate';
  return arch === 1 ? 'BungalowBay' : 'StairScreen';
}
