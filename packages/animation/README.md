# unity-asset-reader-animation

[![npm version](https://img.shields.io/npm/v/unity-asset-reader-animation?logo=npm)](https://www.npmjs.com/package/unity-asset-reader-animation)

Read Unity animations as plain data, and export animated characters to glTF. It is an add-on for
[`unity-asset-reader`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/core/README.md):

- `clipCurves()` decodes a Unity `AnimationClip` into the curves
  [AssetStudio](https://github.com/Razviar/assetstudio)'s `.anim` export holds, as plain data.
- `sceneToGltf()` writes a GameObject's scene (its hierarchy, skinned meshes, blend shapes and
  those curves) as a binary glTF 2.0 file.

It is synchronous, and it runs anywhere `unity-asset-reader` does: browsers, Workers,
Node.js.

## Terms used here

- **Curve**: how one animated value changes over time, such as a bone's position or a blend
  shape's weight.
- **Keyframe** (key): one point of a curve, with a time, a value and two slopes (tangents). Unity
  draws a cubic (Hermite) curve between two keys, shaped by the out slope of the first and the in
  slope of the second.
- **Transform**: the component that gives a GameObject (an object of a Unity scene) its position,
  rotation, scale and parent.
- **Path**: where the animated object sits below the GameObject that plays the clip, as Transform
  names joined by `/` (`""` for that GameObject itself).
- **Mecanim clip**: a clip for an `Animator`. It stores its curves packed in `m_MuscleClip`. A
  **legacy** clip, listed by the older `Animation` component, keeps plain curve arrays.
- **Humanoid clip and muscles**: a clip made for Unity's humanoid rig. It does not store bone
  rotations. It stores "muscle" values instead: one number per way a body part can turn, such as
  `Spine Front-Back`, relative to the joint's limits. So the clip plays on any humanoid character.
  The rig's `Avatar` holds the bones and limits that turn muscles into rotations.
- **glTF 2.0**: an open 3D file format. A `.glb` file is its binary, single-file form.

## Install

```bash
npm install unity-asset-reader unity-asset-reader-animation
```

`unity-asset-reader` is a peer dependency, so your app has exactly one copy of the parser. This
package needs version `^2.1.0` of it.

## Usage

```js
import { load } from "unity-asset-reader";
import { clipCurves } from "unity-asset-reader-animation";

const env = load(bytes);
for (const asset of env.assets("AnimationClip")) {
  const { rotation, position, float, events } = clipCurves(env, asset.reader);
  for (const curve of position) {
    console.log(curve.path, curve.keyframes.map((k) => [k.time, k.value]));
  }
}
```

Load the bundle that holds the clip's `Avatar`, `Animator` or `Animation` with the clip, so the
curve paths get their names (see [What it returns](#what-it-returns)).

## Common tasks

### Export a character with its animations to glTF

Pass the scene's root (a GameObject, or its Animator) and the clips to play on it.

```js
import { sceneToGltf } from "unity-asset-reader-animation";

const animator = [...env.assets("Animator")][0].reader;
const clips = [...env.assets("AnimationClip")].map((asset) => asset.reader);
const glb = sceneToGltf(env, animator, { clips });
```

The result is the `.glb` file's bytes. In Node.js, write it to a file:

```js
import { writeFileSync } from "node:fs";

writeFileSync("scene.glb", glb);
```

See [glTF scene export](#gltf-scene-export) for what the file holds, and
[Easing between keys](#easing-between-keys) for how the exported animations move.

### Read a clip's events

`events` is the clip's `m_Events`: the functions Unity calls at given times.

```js
const { events } = clipCurves(env, asset.reader);
for (const event of events) {
  console.log(event.time, event.functionName, event.data);
}
```

### Read humanoid muscle curves

A humanoid clip's curves come out as `float` curves on path `""`, named after their muscle
(`RootT.y`, `Spine Front-Back`, `LeftHand.Index.Spread`). `muscleName(attribute)` gives the same
name for a muscle binding's attribute number. To get bone rotations instead, export the scene with
`sceneToGltf()` (see [Humanoid clips](#humanoid-clips)).

## API reference

| Export | What |
|---|---|
| `clipCurves(env, clip)` | The curves and events of an `AnimationClip`, as a `ClipCurves`. `clip` is the clip's object reader (`asset.reader`), one of `env.objects`. |
| `sceneToGltf(env, root, { clips })` | The scene of `root` (a GameObject, or an Animator for its GameObject) as a `.glb` (`Uint8Array`), animated by `clips`. See [glTF scene export](#gltf-scene-export). |
| `SceneToGltfOptions` | The options of `sceneToGltf()`: `SceneToGltfOptions.clips`, AnimationClip readers, each read as `clipCurves()` reads it. |
| `muscleName(attribute)` | Names a humanoid muscle binding as AssetStudio does (`RootT.y`, `Spine Front-Back`); `clipCurves()` uses it for every muscle curve. |
| `ClipCurves` | What `clipCurves()` returns: the `Curves` lists and `events`. |
| `Curves` | The lists `rotation`, `euler`, `position`, `scale`, `float` and `pptr`. |
| `TransformCurve` | A curve with `path` and `keyframes`. |
| `FloatCurve` | A curve with `path`, `attribute`, `classId` and `keyframes`. |
| `PPtrCurve` | An object reference curve with `path`, `attribute`, `classId` and `keyframes`. |
| `CurveKey` | A keyframe: `time`, `value`, `inSlope` and `outSlope`. |
| `PPtrKey` | A key of a `PPtrCurve`: `time` and `value` (a `PPtr`). |

Full JSDoc is in the package's type declarations, so your editor shows it on hover.

### Errors

`clipCurves()` throws:

- a `TypeError` for an object of another class;
- a `CorruptError` for a damaged clip or hierarchy:
  - dense samples or constants that end before their curves do;
  - a curve without a binding, a Transform binding of an unknown channel, or an object reference
    index outside the clip's table;
  - a key at a time that is not finite;
  - a cycle in the hierarchy the paths are named from, or more than 1024 levels;
- an `UnsupportedError` for an engine property or humanoid muscle number AssetStudio does not know;
- an `Error` when a GameObject the paths go through has no Transform, or an Animator's GameObject is
  not loaded;
- what reading the objects throws.

`sceneToGltf()` throws what `clipCurves()` throws, except for properties it does not write: one
AssetStudio does not know, for example, is skipped. It also throws:

- a `TypeError` for a root that is neither a GameObject nor an Animator;
- an `UnsupportedError` for:
  - an optimized hierarchy, from which Unity removed the bones' GameObjects: the Animator's
    `m_HasTransformHierarchy` is false, or a skinned renderer has bind poses but no `m_Bones`.
    AssetStudio rebuilds these, this package does not;
  - a skin glTF cannot hold: bones not one per bind pose, a bone outside the hierarchy, or a bone
    listed twice with different bind poses (the error names its index);
  - a mesh without positions or triangles;
  - a statically batched mesh whose batch root is outside the exported hierarchy;
  - a humanoid clip of more than 65,536 samples (18 minutes at 60 per second);
- a `CorruptError` for indices past the data, a damaged compressed rotation curve, or a cycle in the
  hierarchy or above the root.

## What it returns

`clipCurves()` returns the lists of AssetStudio's `.anim` file, in the same order:

- `rotation` (quaternions), `euler`, `position` and `scale` (vectors): each curve has the
  Transform's `path` and its `keyframes`.
- `float`: each curve has a `path`, an `attribute` (the animated property), a `classId` (the class
  of the component that holds it) and its `keyframes`.
  - Humanoid curves are named after their muscle, on path `""` and class 95 (`Animator`).
  - Blend shape weights are `blendShape.<name>`.
- `pptr`: curves of object references, such as a sprite swap. Each key has a time and a `PPtr`,
  Unity's pointer to an object.
- `events`: the clip's `m_Events`.

Each keyframe of the other curves holds `time`, `value`, `inSlope` and `outSlope`. Every number is a
float32 value, computed as AssetStudio computes it.

### Mecanim clips

A Mecanim clip stores its curves in three forms, which are decoded as AssetStudio decodes them:

- **Streamed keys** keep their out slopes. Their in slopes are computed from the key before (a
  stepped segment, which holds its value until the next key, gives `Infinity`). In float curves both
  slopes are 0. `sceneToGltf()` uses the slopes Unity plays instead, see
  [Easing between keys](#easing-between-keys).
- **Dense samples**, one value per frame, become a key per frame, with slopes of 0. Frame `i` is at
  `m_DenseClip.m_BeginTime + i / m_SampleRate`, where Unity plays it. AssetStudio's `.anim` export
  leaves `m_BeginTime` out, so its times differ for a clip whose first key is not at 0.
- **Constants** become a key at time 0 and one at the clip's last frame, with slopes of 0. A clip
  that ends before 0 gets the last one only.

The clip does not store names. It stores a CRC-32 hash of each path and property, and the names are
looked up in the loaded files:

- A path is named from the loaded `Avatar`s, and from the hierarchy of each `Animator` or legacy
  `Animation` component that plays the clip. Load the bundle that holds them with the clip. A path
  that nothing names is `path_<hash>`.
- Blend shapes and material properties are named from the renderer at the curve's path. Without it
  they stay numbers.
- Engine properties AssetStudio does not name are `typetree_<hash>`, script fields
  `script_<hash>`.

A legacy clip's curves are added after the decoded ones, as AssetStudio does.

## glTF scene export

`sceneToGltf()` writes what AssetStudio's FBX export writes, as a binary glTF 2.0 file. The Khronos
glTF validator finds no error in the files the tests export.

### Nodes and meshes

- **Nodes**: the root, everything below it, and its ancestors, each with its GameObject's local
  position, rotation and scale. Inactive GameObjects are written too.
- **Meshes**: the mesh of each SkinnedMeshRenderer and MeshRenderer from the root down, with
  `POSITION`, `NORMAL` and `TEXCOORD_0`. The ancestors' meshes are left out, as in AssetStudio.
  Materials, tangents, colours and other UV channels are not written, nor are the normals of a mesh
  when one is not unit length.
- **Skins**: the joints are the renderer's `m_Bones`, in order. The inverse bind matrices are the
  mesh's bind poses, and `JOINTS_0` and `WEIGHTS_0` its bone weights.
  - Weights that do not sum to 1, as glTF requires, are scaled. A vertex whose weights are all 0 is
    on its first bone.
  - A bone listed twice with equal bind poses is one joint, and a vertex weighted to both gets the
    sum of the weights.
  - A renderer without bones writes its mesh unskinned, if the mesh has no bind poses.
- **Blend shapes**: a morph target per blend shape. A Unity blend shape can have several frames;
  glTF has no in-between frames, so only the last one (full weight) is written. A weight of 1 is the
  full shape.

**Statically batched meshes.** Static batching is a Unity build option that combines the meshes of
many objects into one, with the vertices already in place.

- Each object gets only the submeshes its renderer draws. The vertices are written once and shared.
- The mesh is on a node of its own with the object's name, below the static batch root's node, or at
  the root of the glTF scene when there is no batch root. The object's own node keeps its transform
  and has no mesh.
- AssetStudio instead resets the position and rotation of the object and all its parents, which
  moves their other children.
- Not checked against Unity: that the vertices are relative to the batch root, or in world space
  without one.

### Animations

Each clip becomes a glTF animation with `translation`, `rotation`, `scale` and blend shape `weights`
channels.

- Paths and blend shapes are named from the root's own hierarchy first, then as `clipCurves()` names
  them. So the clips of an `AnimatorOverrideController` are written in full, although `clipCurves()`
  may not find their names.
- Channels are cubic splines (`CUBICSPLINE`) with the keys' slopes as tangents, which is how Unity
  draws its curves too. See [Easing between keys](#easing-between-keys).
- A stepped key (an infinite slope) holds its value and jumps just before the next key. A channel
  with only stepped keys is `STEP`.
- glTF has no times below 0. A clip whose start time (`m_StartTime`) is below 0 is moved to start at
  0, as an `Animator` plays it. What a clip has before its start is left out. Legacy clips are not
  moved, since an `Animator` does not play them.
- Unity's weighted tangents are written as plain ones: their weights are ignored.
- Euler curves become rotations, converted as Unity's `Quaternion.Euler` does. They are exact at the
  keys, and approximate between them.
- A legacy clip's `m_CompressedRotationCurves` become `LINEAR` rotation channels from their times
  and quaternions, as in AssetStudio's FBX export. Their packed slopes are not used. If a path also
  has a plain rotation curve, that one is written.
- Humanoid clips become rotations of the bones, when the root's Animator has a humanoid Avatar. They
  replace any other curve on those bones. Without such an Avatar the muscle curves are skipped. See
  [Humanoid clips](#humanoid-clips).

Skipped, since glTF has no channel for them:

- `m_IsActive`, and every other float or object reference curve;
- curves whose path names no node;
- some curves of a humanoid clip, listed under [Humanoid clips](#humanoid-clips).

### Easing between keys

Between the keys, the curves of the exported animation have the values Unity plays. This was checked
against the Unity 6000.3 editor, at and between the keys:

- **Streamed keys** use the slopes stored in the clip, blend shape weights and humanoid muscles
  included.
- **Dense samples** (one value per frame) are joined by straight lines.
- **Humanoid bones** are the exception: they are exact at the clip's frames and keys, and approximate
  between them, where glTF turns them straight from one to the next. In a test clip of 10 frames per
  second an arm was up to 1.4 degrees off. The more frames per second a clip has, the closer it is.

`clipCurves()` is different on purpose: it gives the curves as AssetStudio's `.anim` export writes
them, where the slopes of float curves and of dense samples are 0. So a Mecanim clip's float curves
cannot be played exactly from its result: the stored slopes of streamed ones are not in it.

### Coordinate conversion

Unity's space is left-handed and glTF's is right-handed. The scene is converted as AssetStudio and
`meshToGltf()` of `unity-asset-reader-mesh` do it:

- positions, translations and blend shape deltas get x negated;
- rotations get y and z negated;
- bind poses are mirrored on both sides;
- triangles reverse their winding (the order of their corners).

## Humanoid clips

In short:

- **What is converted**: the muscle curves of a humanoid clip, and its body rotation (`RootQ`),
  become rotations of the human bones in the glTF file, fingers included.
- **How accurate**: for the same muscle values, every bone's rotation is within 8e-7 rad of Unity's,
  the Hips' within 7.1e-5 rad. This was measured on three test rigs, in Unity 2019.4, 2020.3, 2022.3,
  6000.3 and 6000.6.
- **What is not converted**: the body position (`RootT`), the motion curves (`MotionT`, `MotionQ`),
  the IK goals (`LeftFootT`, ...) and the translation DoFs. The Hips keep the position they have in
  the skeleton, so movement of the whole body, such as a jump, is not in the file.

The rest of this section explains how the conversion works.

### Where the conversion comes from

AssetStudio does not convert muscles to bone rotations. This conversion is derived from the Avatar's
own data (`m_Avatar.m_Human`) and Unity's public documentation:

- [Muscle definitions](https://docs.unity3d.com/Manual/MuscleDefinitions.html)
- [HumanPose](https://docs.unity3d.com/ScriptReference/HumanPose.html)
- [HumanTrait](https://docs.unity3d.com/ScriptReference/HumanTrait.html)
- [HumanLimit](https://docs.unity3d.com/ScriptReference/HumanLimit.html)
- [HumanDescription](https://docs.unity3d.com/ScriptReference/HumanDescription.html)

### The steps

1. Each muscle is an angle on one axis of one bone. A value of 0 is the centre of the joint's limit,
   1 is its maximum (`m_Limit.m_Max`) and -1 its minimum (`m_Limit.m_Min`).
2. A bone's rotation in its human parent's space is
   `m_PreQ * swingTwist(m_Sgn * angles) * conj(m_PostQ)`. The X angle twists the bone about its own
   axis. Then Y and Z swing it about an axis of the YZ plane, each entering as the tangent of its
   half angle.
3. Upper arms, forearms, upper legs and lower legs keep only a share of their twist and pass the
   rest to the child bone. The Avatar sets the shares (`m_ArmTwist`, `m_ForeArmTwist`,
   `m_UpperLegTwist`, `m_LegTwist`).
4. The fingers turn the same way, without twist: a proximal bone by its `Spread` (Y) and
   `1 Stretched` (Z) muscles, the intermediate and distal ones by `2 Stretched` and `3 Stretched`
   (Z).
5. If the Avatar has no UpperChest bone, the UpperChest muscles turn the Chest too, each over half
   the Chest's own limit on that side.
6. The Hips turn so that the body has the clip's `RootQ`. The body's up direction runs from the
   middle of the upper legs to the middle of the upper arms, and its right from the left upper leg
   and arm to the right ones.
7. The clip is sampled at its `m_SampleRate` and at every key, and written as `LINEAR` rotation
   channels.

## Not included

- YAML (`.anim` text) output.
- A humanoid clip's body position and root motion (see
  [Humanoid clips](#humanoid-clips)).
- `m_CompressedRotationCurves` in `clipCurves()`: AssetStudio's `.anim` leaves them compressed too.
  `sceneToGltf()` writes them.

## How it is tested

- `clipCurves()` is tested against the curves of AssetStudio's own `.anim` export, from clips
  built by Unity 2019.4, 2020.3, 2022.3 and 6000.3.
- Humanoid clips are checked against the bone poses the Unity editor makes from the same muscles.
  The three rigs differ in bind pose, joint limits, twist shares, and in having an UpperChest and
  fingers (see
  [`fixtures/BUILDING.md`](https://github.com/fatal10110/unity-asset-reader/blob/main/fixtures/BUILDING.md),
  sections 28 and 31).
- Euler curves in glTF have nothing to be checked against: AssetStudio converts them with the native
  FBX SDK.

## Requirements

Node.js 20.19+ or 22.12+ (`engines`: `^20.19.0 || >=22.12.0`), the same as `unity-asset-reader`,
or any browser `unity-asset-reader` runs in.

## Acknowledgements

- [AssetStudio](https://github.com/Razviar/assetstudio) (MIT, © Perfare, RazTools, Razviar):
  `clipCurves()` is hand-ported from its `AnimationClipConverter.cs`, `AnimationClipExtensions.cs`,
  `CustomCurveResolver.cs` and `MuscleHelper.cs` (`AssetStudio.Utility/YAML/`), `StreamedClip.ReadData`
  and its CRC-32, and it is tested against the curves of AssetStudio's own `.anim` export, from
  clips built by Unity 2019.4, 2020.3, 2022.3 and 6000.3.
- [UnityPy](https://github.com/K0lb3/UnityPy) (MIT, © K0lb3): names the fixture objects the tests
  convert.

The full list is in the [repository README](https://github.com/fatal10110/unity-asset-reader/blob/main/README.md#acknowledgements).

## License

MIT. `clipCurves()` ports parts of AssetStudio (MIT); see
[`NOTICE`](https://github.com/fatal10110/unity-asset-reader/blob/main/packages/animation/NOTICE).
