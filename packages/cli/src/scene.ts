// Ported from AssetStudio.Utility/ModelConverter.cs (MIT, © Perfare / RazTools / Razviar)

// Only which clips a GameObject plays is upstream's; sceneToGltf() does the converting.
import {
  ClassID,
  walk,
  type Animation,
  type Animator,
  type AnimatorController,
  type AnimatorOverrideController,
  type Env,
  type ObjectReader,
  type PPtr,
} from "unity-asset-reader";
import { sceneToGltf } from "unity-asset-reader-animation";

/**
 * The clips the components of one GameObject play, each once, as upstream's
 * `CollectAnimationClip` and `ConvertMeshRenderer` find them: those the
 * controller of its Animator lists, and the `m_Animations` of its legacy
 * Animation. For an override controller, upstream takes the clips of the
 * controller it overrides; the clips it plays instead are added here. A clip or
 * controller that is not loaded is left out, as upstream.
 */
function clipsOf(env: Env, components: ObjectReader[]): ObjectReader[] {
  const clips = new Set<ObjectReader>();
  const follow = (pointer: PPtr, from: ObjectReader): ObjectReader | undefined => {
    const found = env.resolve(pointer, from);
    return found.status === "found" ? found.object : undefined;
  };
  const add = (pointers: PPtr[], from: ObjectReader): void => {
    for (const pointer of pointers) {
      const clip = follow(pointer, from);
      if (clip?.type === ClassID.AnimationClip) clips.add(clip);
    }
  };
  for (const component of components) {
    if (component.type === ClassID.Animation) {
      add(component.read<Animation>().m_Animations, component);
    }
    if (component.type !== ClassID.Animator) continue;
    let controller = follow(component.read<Animator>().m_Controller, component);
    if (controller?.type === ClassID.AnimatorOverrideController) {
      const { m_Controller, m_Clips } = controller.read<AnimatorOverrideController>();
      add(
        m_Clips.map((clip) => clip.m_OverrideClip),
        controller,
      );
      controller = follow(m_Controller, controller);
    }
    if (controller?.type === ClassID.AnimatorController) {
      add(controller.read<AnimatorController>().m_AnimationClips, controller);
    }
  }
  return [...clips];
}

/**
 * The GameObjects below `root` that play clips. Those clips name their nodes
 * from the GameObject that plays them, so each needs a `.glb` of its own.
 */
export function clipPlayersBelow(env: Env, root: ObjectReader): ObjectReader[] {
  const players: ObjectReader[] = [];
  try {
    for (const { gameObject, components, parent } of walk(env, root)) {
      if (!parent) continue;
      let plays = true;
      try {
        plays = clipsOf(env, components).length > 0;
      } catch {
        // Kept: sceneGlb() fails on it too, and is reported.
      }
      if (plays) players.push(gameObject);
    }
  } catch {
    // A damaged hierarchy: sceneGlb() of the root fails on it too, and is reported.
  }
  return players;
}

/**
 * A GameObject's hierarchy as `.glb`, animated with the clips it plays.
 *
 * @returns the file, or `undefined` when it would hold nodes only
 * @throws what `walk()`, reading the components and `sceneToGltf()` throw
 */
export function sceneGlb(env: Env, gameObject: ObjectReader): Uint8Array | undefined {
  // The first node walked is the GameObject itself.
  const [node] = walk(env, gameObject);
  const glb = sceneToGltf(env, gameObject, { clips: clipsOf(env, node!.components) });
  // The JSON chunk: its length at byte 12, its text from byte 20 (glTF 2.0, "Binary glTF Layout").
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as {
    meshes?: unknown[];
    animations?: unknown[];
  };
  return json.meshes || json.animations ? glb : undefined;
}
