import {loadAsset,mountAsset,meshes,disposeAsset,surfaceVariants} from './assets.js';

// The local mirror uses the game's actual sky, practical lights, reflections,
// renderer and camera. Assets are staged without editing streamed city data.
export function installAssetPreview({THREE,AMD,scene}) {
  const site={x:-12417.82,z:398.33,face:[-12407.72,397.98],name:'Bopal court · asset preview'};
  let asset,surfaces,revision=0,period='noon';
  window.assetPreview={
    setTime(name){period=name;AMD.setTime(name);},
    setSurface(name){surfaces?.apply(name); AMD.poke();},
    async show({entry,variant,part,lod}) {
      const turn=++revision;
      const object=await loadAsset(variant,entry.material);
      if(turn!==revision){disposeAsset(object.scene);return;}
      if(asset){asset.removeFromParent();surfaces.dispose();disposeAsset(asset);}
      asset=object.scene;
      surfaces=surfaceVariants(asset);
      AMD.travelTo(site);
      AMD.setTime(period);
      mountAsset(asset,entry,part,lod);
      const box=new THREE.Box3();
      asset.updateMatrixWorld(true);
      const global=new THREE.Box3();
      for(const item of meshes(asset)){
        if(!item.visible)continue;
        box.setFromObject(item);
        global.union(box);
      }
      if(global.isEmpty())global.setFromObject(asset);
      const center=global.getCenter(new THREE.Vector3());
      const x=site.x+2,z=site.z-.7;
      asset.position.set(x-center.x,AMD.groundAt(x,z,1)-global.min.y+.02,z-center.z);
      asset.name='Asset Studio preview';
      scene.add(asset);
      AMD.poke();
    },
    reset(){AMD.travelTo(site);},
  };
}
