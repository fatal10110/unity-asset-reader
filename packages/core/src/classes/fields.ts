// The TypeScript-style shapes of `asset.data` (#184): the low-level reader
// results (`obj.read()`) under camelCase names without Unity's `m_` prefix.
// Not a port: a renaming on top of the ported readers, which keep Unity's
// names because the UnityPy goldens and upstream compare against them.
//
// Naming: `<UnityType>Fields` is the friendly form of the low-level
// `<UnityType>`. Every renamed field cites its Unity name in its JSDoc. One
// rule and a table of exceptions name them all (Helpers, at the end); a
// `to*Fields` function adds only what is particular to its class.

import { BuildTarget } from "../serialized/BuildTarget.js";
import type { ObjectReader, Quaternion, Vector3, XForm } from "../serialized/ObjectReader.js";
import { typeTreeOf, type TypeTreeObject } from "../serialized/TypeTreeReader.js";
import type { AssetBundle, AssetBundleScriptInfo, AssetInfo } from "./AssetBundle.js";
import type {
  AnimationClip,
  AnimationClipBindingConstant,
  AnimationCurve,
  AnimationEvent,
  ClipMuscleConstant,
  CompressedAnimationCurve,
  ConstantClip,
  FloatCurve,
  Keyframe,
  PPtrCurve,
  QuaternionCurve,
  StreamedClip,
  Vector3Curve,
} from "./AnimationClip.js";
import type { Animation } from "./AnimationComponent.js";
import type { Animator } from "./Animator.js";
import type {
  HandPose,
  HumanPose,
  OffsetPtr,
  ValueArrayConstant,
  ValueConstant,
} from "./animation.js";
import type {
  AnimatorController,
  Blend1dDataConstant,
  Blend2dDataConstant,
  BlendDirectDataConstant,
  BlendTreeConstant,
  BlendTreeNodeConstant,
  ConditionConstant,
  ControllerConstant,
  HumanPoseMask,
  LayerConstant,
  MotionNeighborList,
  SelectorStateConstant,
  SelectorTransitionConstant,
  SkeletonMask,
  SkeletonMaskElement,
  StateConstant,
  StateKey,
  StateMachineBehaviourVectorDescription,
  StateMachineConstant,
  StateRange,
  TransitionConstant,
  ValueArray,
} from "./AnimatorController.js";
import type {
  AnimationClipOverride,
  AnimatorOverrideController,
} from "./AnimatorOverrideController.js";
import type { AudioClipData } from "./AudioClip.js";
import type {
  Avatar,
  AvatarConstant,
  Axes,
  Hand,
  Human,
  HumanBone,
  HumanDescription,
  Limit,
  Skeleton,
  SkeletonBone,
  SkeletonBoneLimit,
  SkeletonNode,
  SkeletonPose,
} from "./Avatar.js";
import type { CharacterInfo, Font, Rectf } from "./Font.js";
import type { ComponentPair, GameObject } from "./GameObject.js";
import type {
  CompressedMesh,
  MeshData,
  MeshLodInfo,
  MinMaxAABB,
  PackedFloatVector,
  PackedIntVector,
  VertexBoneWeights,
} from "./Mesh.js";
import type {
  BuildTextureStackReference,
  Color,
  Material,
  UnityPropertySheet,
  UnityTexEnv,
  Vector2,
} from "./Material.js";
import type { MeshFilter } from "./MeshFilter.js";
import type { MonoBehaviour } from "./MonoBehaviour.js";
import type { MonoScript, Hash128 } from "./MonoScript.js";
import type { MovieTexture } from "./MovieTexture.js";
import type { PPtr } from "./PPtr.js";
import type { RectTransform } from "./RectTransform.js";
import type { MeshRenderer, Renderer, SkinnedMeshRenderer, StaticBatchInfo } from "./Renderer.js";
import type {
  CubemapArrayData,
  CubemapData,
  MonoBehaviourData,
  Texture2DArrayData,
  Texture2DData,
  Texture3DData,
} from "./registry.js";
import type {
  Binding,
  BufferBinding,
  MatrixParameter,
  ProgramParameters,
  SerializedPass,
  SerializedProgram,
  SerializedProperty,
  SerializedShader,
  SerializedShaderState,
  SerializedSubProgram,
  SerializedTagMap,
  Shader,
  ShaderBindChannel,
  VectorParameter,
} from "./Shader.js";
import type {
  AABB,
  BlendShapeData,
  BoneWeights4,
  ChannelInfo,
  GUID,
  Matrix4x4,
  SecondarySpriteTexture,
  Sprite,
  SpriteBone,
  SpriteRenderData,
  SpriteVertex,
  SubMesh,
  Vector4,
  VertexData,
} from "./Sprite.js";
import type { SpriteAtlas, SpriteAtlasData, SpriteInstanceData } from "./SpriteAtlas.js";
import { textAssetString, type TextAsset } from "./TextAsset.js";
import type { GLTextureSettings, StreamingInfo } from "./Texture2D.js";
import type { TextureFormat } from "./TextureFormat.js";
import type { Transform } from "./Transform.js";
import type { StreamedResource, VideoClipData } from "./VideoClip.js";
import { atLeast } from "./version.js";

// ---------------------------------------------------------------------------
// Shared bases

/**
 * The fields every object of an editor file (`BuildTarget.NoTarget`) starts
 * with; a player build stores none of them, and then they are absent.
 */
export interface EditorExtensionFields {
  /** Unity: `m_ObjectHideFlags`. Editor file only. */
  objectHideFlags?: number;
  /** Unity: `m_ExtensionPtr`. Editor file, Unity 3.4 only. */
  extensionPtr?: PPtr;
  /** Unity: `m_PrefabParentObject`. Editor file, Unity 3.5 to 2018.1. */
  prefabParentObject?: PPtr;
  /**
   * Unity: `m_CorrespondingSourceObject`. Editor file, Unity 2018.2 and later:
   * `prefabParentObject` renamed.
   */
  correspondingSourceObject?: PPtr;
  /** Unity: `m_PrefabInternal`. Editor file, Unity 3.5 to 2018.2. */
  prefabInternal?: PPtr;
  /** Unity: `m_PrefabInstance`. Editor file, Unity 2018.3 and later. */
  prefabInstance?: PPtr;
  /** Unity: `m_PrefabAsset`. Editor file, Unity 2018.3 and later. */
  prefabAsset?: PPtr;
}

/** {@link EditorExtensionFields} and the object's name. */
export interface NamedObjectFields extends EditorExtensionFields {
  /** Unity: `m_Name`. */
  name: string;
}

/** The fields every texture class starts with (Unity's `Texture`). */
export interface TextureFields extends NamedObjectFields {
  /** Unity: `m_ForcedFallbackFormat`. Unity 2017.3 to 2023.1. */
  forcedFallbackFormat?: TextureFormat;
  /** Unity: `m_DownscaleFallback`. Unity 2017.3 to 2023.1. */
  downscaleFallback?: boolean;
  /** Unity: `m_IsAlphaChannelOptional`. Unity 2020.2 and later. */
  isAlphaChannelOptional?: boolean;
}

// ---------------------------------------------------------------------------
// AssetBundle

/** The friendly form of {@link AssetBundle}. */
export interface AssetBundleFields extends NamedObjectFields {
  /**
   * Unity: `m_PreloadTable`. Every object the bundle's assets need, their
   * dependencies included.
   */
  preloadTable: PPtr[];
  /**
   * Unity: `m_Container`. Asset path (`"assets/ui/logo.png"`, lower-cased by
   * Unity) to asset, in the order Unity wrote them; a path may repeat.
   */
  container: [string, AssetInfo][];
  /** Unity: `m_MainAsset`. */
  mainAsset: AssetInfo;
  /** Unity: `m_ScriptCompatibility`. Unity 3.4 to 4.x. */
  scriptCompatibility?: AssetBundleScriptInfo[];
  /** Unity: `m_ClassCompatibility`. Unity 3.5 to 4.x: class id to class version. */
  classCompatibility?: [number, number][];
  /** Unity: `m_ClassVersionMap`. Unity 5.4 only: class id to class version. */
  classVersionMap?: [number, number][];
  /** Unity: `m_RuntimeCompatibility`. Unity 4.2 and later. */
  runtimeCompatibility?: number;
  /** Unity: `m_AssetBundleName`. Unity 5.0 and later. */
  assetBundleName?: string;
  /** Unity: `m_Dependencies`. Unity 5.0 and later: the bundles this one needs. */
  dependencies?: string[];
  /** Unity: `m_IsStreamedSceneAssetBundle`. Unity 5.0 and later. */
  isStreamedSceneAssetBundle?: boolean;
  /** Unity: `m_ExplicitDataLayout`. Unity 2017.3 and later. */
  explicitDataLayout?: number;
  /** Unity: `m_PathFlags`. Unity 2017.1 and later. */
  pathFlags?: number;
  /** Unity: `m_SceneHashes`. Unity 2017.3 and later: scene path to scene hash. */
  sceneHashes?: [string, string][];
}

/**
 * An `AssetBundle` as {@link AssetBundleFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAssetBundleFields(data: AssetBundle): AssetBundleFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// TextAsset

/** The friendly form of {@link TextAsset}, with its content decoded too. */
export interface TextAssetFields extends NamedObjectFields {
  /**
   * Unity: `m_Script`. The file's content as it is stored (`.txt`, `.json`,
   * `.bytes`, ...), a view into the object's bytes (R7).
   */
  bytes: Uint8Array;
  /**
   * `bytes` decoded as UTF-8 by {@link textAssetString}: invalid sequences
   * become U+FFFD. Decoded on first access and kept, so a binary TextAsset
   * costs nothing until it is asked for.
   */
  readonly text: string;
  /** Unity: `m_PathName`. Unity 3.4 to 2017.1 only: the source asset's path. */
  pathName?: string;
}

/**
 * A `TextAsset` as {@link TextAssetFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toTextAssetFields(data: TextAsset): TextAssetFields {
  const { m_Script: bytes, ...rest } = data;
  let text: string | undefined;
  return {
    ...renamed(rest),
    bytes,
    get text(): string {
      text ??= textAssetString(data);
      return text;
    },
  };
}

// ---------------------------------------------------------------------------
// MonoBehaviour

/** The friendly form of {@link MonoBehaviourData}: the header, and the script's fields apart. */
export interface MonoBehaviourFields extends EditorExtensionFields {
  /**
   * Unity: `m_GameObject`. The GameObject it is attached to; a null pointer
   * for a ScriptableObject.
   */
  gameObject: PPtr;
  /** Unity: `m_Enabled`, a `UInt8`: `true` when it is not 0. */
  enabled: boolean;
  /** Unity: `m_EditorHideFlags`. Editor file only. */
  editorHideFlags?: number;
  /** Unity: `m_Script`. The `MonoScript` naming its C# class. */
  script: PPtr;
  /** Unity: `m_Name`. The asset's name; `""` for a component on a GameObject. */
  name: string;
  /** Unity: `m_EditorClassIdentifier`. Editor file, Unity 4.2 and later. */
  editorClassIdentifier?: string;
  /**
   * The script's own serialized fields, under the names the script gives
   * them: the object's type tree without the header fields above. Absent
   * when the file has no type tree and `load()` was given none for the script
   * in `LoadOptions.typeTrees`, as a type tree is the only way to read them
   * here (see {@link MonoBehaviourData}).
   */
  fields?: TypeTreeObject;
}

/** The header of a {@link MonoBehaviourData}, without the script's fields. */
interface MonoBehaviourHeader extends MonoBehaviour {
  m_EditorHideFlags?: number;
  m_EditorClassIdentifier?: string;
}

/** The {@link MonoBehaviourData} keys that are header in every build. */
const PLAYER_HEADER = ["m_GameObject", "m_Enabled", "m_Script", "m_Name"];

/**
 * The {@link MonoBehaviourData} keys that are header, not the script's fields.
 * Only a file built for the editor has the editor's names in its header, the
 * prefab pointers by Unity version as `readEditorExtension()` has them; any
 * other build leaves these names to the script (#382).
 */
function monoBehaviourHeader({ platform, version }: ObjectReader): ReadonlySet<string> {
  if (platform !== BuildTarget.NoTarget) return new Set(PLAYER_HEADER);

  const names = [...PLAYER_HEADER, "m_ObjectHideFlags", "m_EditorHideFlags"];
  if (atLeast(version, 2018, 3)) {
    names.push("m_CorrespondingSourceObject", "m_PrefabInstance", "m_PrefabAsset");
  } else if (atLeast(version, 2018, 2)) {
    names.push("m_CorrespondingSourceObject", "m_PrefabInternal");
  } else if (atLeast(version, 3, 5)) {
    names.push("m_PrefabParentObject", "m_PrefabInternal");
  } else if (atLeast(version, 3, 4)) {
    names.push("m_ExtensionPtr");
  } else {
    // An unknown version (all 0) or one before 3.4: the type tree still reads
    // the object, but nothing says which of the names its header has.
    names.push(
      "m_ExtensionPtr",
      "m_PrefabParentObject",
      "m_CorrespondingSourceObject",
      "m_PrefabInternal",
      "m_PrefabInstance",
      "m_PrefabAsset",
      "m_EditorClassIdentifier",
    );
  }
  // 4.2+
  if (atLeast(version, 4, 2)) names.push("m_EditorClassIdentifier");
  return new Set(names);
}

/**
 * A `MonoBehaviour` as {@link MonoBehaviourFields}.
 *
 * @param data what `obj.read()` returns for the object
 * @param reader the object it was read from: its type tree, or the lack of
 *   one, tells whether `data` holds the script's fields (a script with no
 *   fields and a file without type trees give the same keys), and its build
 *   target and Unity version tell which names are header
 */
export function toMonoBehaviourFields(
  data: MonoBehaviourData,
  reader: ObjectReader,
): MonoBehaviourFields {
  const names = monoBehaviourHeader(reader);
  const entries = Object.entries(data);
  const header = Object.fromEntries(
    entries.filter(([key]) => names.has(key)),
  ) as unknown as MonoBehaviourHeader;
  const out: MonoBehaviourFields = { ...renamed(header), enabled: header.m_Enabled !== 0 };
  // The file's own type tree or a supplied one (#339).
  if (typeTreeOf(reader)) {
    // With a type tree, `data` is `readTypeTree()`'s result: every value past
    // the header is a TypeTreeValue.
    out.fields = Object.fromEntries(entries.filter(([key]) => !names.has(key))) as TypeTreeObject;
  }
  return out;
}

// ---------------------------------------------------------------------------
// MonoScript

/** The friendly form of {@link MonoScript}. */
export interface MonoScriptFields extends NamedObjectFields {
  /** Unity: `m_ExecutionOrder`. */
  executionOrder: number;
  /**
   * Unity: `m_PropertiesHash`. A `UInt32` before Unity 5.0, a {@link Hash128}
   * from 5.0: the hash of the class's serialized fields.
   */
  propertiesHash: number | Hash128;
  /** Unity: `m_ClassName`. The C# class name, without its namespace. */
  className: string;
  /** Unity: `m_Namespace`. `""` for the global namespace. */
  namespace: string;
  /** Unity: `m_AssemblyName`. Such as `"Assembly-CSharp.dll"`. */
  assemblyName: string;
  /** Unity: `m_IsEditorScript`. Before Unity 2018.2. */
  isEditorScript?: boolean;
}

/**
 * A `MonoScript` as {@link MonoScriptFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toMonoScriptFields(data: MonoScript): MonoScriptFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Material

/** The friendly form of {@link UnityTexEnv}: one texture slot of a material. */
export interface UnityTexEnvFields {
  /** Unity: `m_Texture`. A null pointer (`m_PathID` 0) when the slot is empty. */
  texture: PPtr;
  /** Unity: `m_Scale`. Tiling. */
  scale: Vector2;
  /** Unity: `m_Offset`. */
  offset: Vector2;
}

/** The friendly form of {@link UnityPropertySheet}: a material's properties by name. */
export interface UnityPropertySheetFields {
  /** Unity: `m_TexEnvs`. Texture slots, such as `"_MainTex"`. */
  texEnvs: [string, UnityTexEnvFields][];
  /** Unity: `m_Ints`. Unity 2021.1 and later: properties declared `Integer`. */
  ints?: [string, number][];
  /** Unity: `m_Floats`. */
  floats: [string, number][];
  /** Unity: `m_Colors`. */
  colors: [string, Color][];
}

/** The friendly form of {@link Material}. */
export interface MaterialFields extends NamedObjectFields {
  /** Unity: `m_Shader`. Usually in another file (a dependency bundle or built-in resources). */
  shader: PPtr;
  /**
   * Unity: `m_ShaderKeywords`. The enabled keywords: a list in Unity 4.1 to
   * 4.x, one space-separated string from 5.0 until 2021.2.18.
   */
  shaderKeywords?: string | string[];
  /** Unity: `m_ValidKeywords`. Unity 2021.2.18 and later. */
  validKeywords?: string[];
  /** Unity: `m_InvalidKeywords`. Unity 2021.2.18 and later. */
  invalidKeywords?: string[];
  /** Unity: `m_LightmapFlags`. Unity 5.0 and later: `MaterialGlobalIlluminationFlags`. */
  lightmapFlags?: number;
  /** Unity: `m_EnableInstancingVariants`. Unity 5.6 and later. */
  enableInstancingVariants?: boolean;
  /** Unity: `m_DoubleSidedGI`. Unity 5.6.2 and later. */
  doubleSidedGI?: boolean;
  /** Unity: `m_CustomRenderQueue`. Unity 4.3 and later: -1 for the shader's own. */
  customRenderQueue?: number;
  /** Unity 5.1 and later: override tags, tag name to value. */
  stringTagMap?: [string, string][];
  /** Unity 5.6 and later: the `LightMode` of each disabled pass. */
  disabledShaderPasses?: string[];
  /** Unity: `m_SavedProperties`. */
  savedProperties: UnityPropertySheetFields;
  /** Unity: `m_BuildTextureStacks`. Unity 2020.1 and later. */
  buildTextureStacks?: BuildTextureStackReference[];
}

/**
 * A `Material` as {@link MaterialFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toMaterialFields(data: Material): MaterialFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Shader

/** The friendly form of {@link SerializedShaderState}: a pass's render state. */
export interface SerializedShaderStateFields
  extends Omit<SerializedShaderState, "m_Name" | "m_Tags" | "m_LOD"> {
  /** Unity: `m_Name`. The pass's name, as written in the shader. */
  name: string;
  /** Unity: `m_Tags`. */
  tags: SerializedTagMap;
  /** Unity: `m_LOD`. */
  lod: number;
}

/** The friendly form of {@link VectorParameter}. */
export interface VectorParameterFields {
  /** Unity: `m_NameIndex`. */
  nameIndex: number;
  /** Unity: `m_Index`. Before Unity 6000.6. */
  index?: number;
  /** Unity: `m_OffsetInConstantBuffer`. Unity 6000.6 and later: `index` renamed. */
  offsetInConstantBuffer?: number;
  /** Unity: `m_ArraySize`. */
  arraySize: number;
  /** Unity: `m_Type`. */
  type: number;
  /** Unity: `m_Dim`. */
  dim: number;
}

/** The friendly form of {@link MatrixParameter}. */
export interface MatrixParameterFields extends Omit<VectorParameterFields, "dim"> {
  /** Unity: `m_RowCount`. */
  rowCount: number;
}

/** The friendly form of {@link StructParameter}. */
export interface StructParameterFields extends Omit<VectorParameterFields, "type" | "dim"> {
  /** Unity: `m_StructSize`. */
  structSize: number;
  /** Unity: `m_VectorMembers`. */
  vectorMembers: VectorParameterFields[];
  /** Unity: `m_MatrixMembers`. */
  matrixMembers: MatrixParameterFields[];
}

/** The friendly form of {@link Binding}. */
export interface BindingFields {
  /** Unity: `m_EncodedData`. */
  encodedData: number;
  /** Unity: `m_Slot`. */
  slot: number;
}

/** The friendly form of {@link TextureParameter}. */
export interface TextureParameterFields {
  /** Unity: `m_NameIndex`. */
  nameIndex: number;
  /** Unity: `m_Index`. Before Unity 6000.6. */
  index?: number;
  /** Unity: `m_SamplerIndex`. Before Unity 6000.6. */
  samplerIndex?: number;
  /** Unity: `m_Binding`. Unity 6000.6 and later. */
  binding?: BindingFields;
  /** Unity: `m_SamplerBinding`. Unity 6000.6 and later. */
  samplerBinding?: BindingFields;
  /** Unity: `m_MultiSampled`. */
  multiSampled: boolean;
  /** Unity: `m_Dim`. */
  dim: number;
}

/** The friendly form of {@link BufferBinding}. */
export interface BufferBindingFields {
  /** Unity: `m_NameIndex`. */
  nameIndex: number;
  /** Unity: `m_Index`. Before Unity 6000.6. */
  index?: number;
  /** Unity: `m_Binding`. Unity 6000.6 and later. */
  binding?: BindingFields;
  /** Unity: `m_ArraySize`. Unity 2020.1 and later. */
  arraySize?: number;
  /** Unity: `m_ResourceType`. Unity 6000.6 and later. */
  resourceType?: number;
}

/** The friendly form of {@link ConstantBuffer}. */
export interface ConstantBufferFields {
  /** Unity: `m_NameIndex`. */
  nameIndex: number;
  /** Unity: `m_MatrixParams`. */
  matrixParams: MatrixParameterFields[];
  /** Unity: `m_VectorParams`. */
  vectorParams: VectorParameterFields[];
  /** Unity: `m_StructParams`. */
  structParams: StructParameterFields[];
  /** Unity: `m_Size`. */
  size: number;
  /** Unity: `m_IsPartialCB`. Unity 2020.3.2 to 2020.3.x, and 2021.1.1 and later. */
  isPartialCB?: boolean;
}

/** The friendly form of {@link UAVParameter}. */
export interface UAVParameterFields {
  /** Unity: `m_NameIndex`. */
  nameIndex: number;
  /** Unity: `m_Index`. Before Unity 6000.6. */
  index?: number;
  /** Unity: `m_OriginalIndex`. Before Unity 6000.6. */
  originalIndex?: number;
  /** Unity: `m_Binding`. Unity 6000.6 and later. */
  binding?: BindingFields;
  /** Unity: `m_OriginalBinding`. Unity 6000.6 and later. */
  originalBinding?: BindingFields;
}

/** The friendly form of {@link SamplerParameter}. */
export interface SamplerParameterFields {
  sampler: number;
  /** Before Unity 6000.6. */
  bindPoint?: number;
  /** Unity: `m_Binding`. Unity 6000.6 and later. */
  binding?: BindingFields;
}

/** The friendly form of {@link SpecializationConstantParameter}. */
export interface SpecializationConstantParameterFields {
  /** Unity: `m_NameIndex`. */
  nameIndex: number;
  /** Unity: `m_Binding`. */
  binding: BindingFields;
}

/** The friendly form of {@link ProgramParameters}. */
export interface ProgramParametersFields {
  /** Unity: `m_SpecializationConstantParams`. Unity 6000.7 and later. */
  specializationConstantParams?: SpecializationConstantParameterFields[];
  /** Unity: `m_VectorParams`. Empty from Unity 6000.7, which dropped the list. */
  vectorParams: VectorParameterFields[];
  /** Unity: `m_MatrixParams`. Empty from Unity 6000.7, which dropped the list. */
  matrixParams: MatrixParameterFields[];
  /** Unity: `m_TextureParams`. */
  textureParams: TextureParameterFields[];
  /** Unity: `m_BufferParams`. */
  bufferParams: BufferBindingFields[];
  /** Unity: `m_ConstantBuffers`. */
  constantBuffers: ConstantBufferFields[];
  /** Unity: `m_ConstantBufferBindings`. */
  constantBufferBindings: BufferBindingFields[];
  /** Unity: `m_UAVParams`. */
  uavParams: UAVParameterFields[];
  /** Unity: `m_Samplers`. */
  samplers: SamplerParameterFields[];
}

/** The friendly form of {@link SerializedSubProgram}: one compiled variant of a stage. */
export interface SerializedSubProgramFields extends Partial<ProgramParametersFields> {
  /** Unity: `m_BlobIndex`. */
  blobIndex: number;
  /** Unity: `m_Channels`, with its `m_Channels` and `m_SourceMap`. */
  channels: { channels: ShaderBindChannel[]; sourceMap: number };
  /** Unity: `m_GlobalKeywordIndices`. Before Unity 2021.2. */
  globalKeywordIndices?: number[];
  /** Unity: `m_LocalKeywordIndices`. Before Unity 2021.2. */
  localKeywordIndices?: number[];
  /** Unity: `m_KeywordIndices`. Unity 2021.2 and later. */
  keywordIndices?: number[];
  /** Unity: `m_ShaderHardwareTier`. */
  shaderHardwareTier: number;
  /** Unity: `m_GpuProgramType`. */
  gpuProgramType: number;
  /** Unity: `m_Parameters`. Unity 2020.3.2 to 2020.3.x, and 2021.1.1 and later. */
  parameters?: ProgramParametersFields;
  /** Unity: `m_ShaderRequirements`. A `bigint` from Unity 2021.1. */
  shaderRequirements: number | bigint;
}

/** The friendly form of {@link SerializedPlayerSubProgram}. */
export interface SerializedPlayerSubProgramFields {
  /** Unity: `m_BlobIndex`. */
  blobIndex: number;
  /** Unity: `m_KeywordIndices`. */
  keywordIndices: number[];
  /** Unity: `m_ShaderRequirements`. */
  shaderRequirements: bigint;
  /** Unity: `m_GpuProgramType`. */
  gpuProgramType: number;
}

/** The friendly form of {@link SerializedProgram}: one stage of a pass, every variant. */
export interface SerializedProgramFields {
  /** Unity: `m_SubPrograms`. */
  subPrograms: SerializedSubProgramFields[];
  /** Unity: `m_PlayerSubPrograms`. Unity 2021.3.10+, 2022.1.13+ and 2022.2 and later. */
  playerSubPrograms?: SerializedPlayerSubProgramFields[][];
  /** Unity: `m_ParameterBlobIndices`. As `playerSubPrograms`. */
  parameterBlobIndices?: number[][];
  /** Unity: `m_CommonParameters`. Unity 2020.3.2 to 2020.3.x, and 2021.1.1 and later. */
  commonParameters?: ProgramParametersFields;
  /** Unity: `m_SerializedKeywordStateMask`. Unity 2022.1 and later. */
  serializedKeywordStateMask?: number[];
}

/** The friendly form of {@link SerializedPass}. */
export interface SerializedPassFields {
  /** Unity: `m_EditorDataHash`. Unity 2020.2 to 2022.x. */
  editorDataHash?: Hash128[];
  /** Unity: `m_Platforms`. Unity 2020.2 to 2022.x. */
  platforms?: Uint8Array;
  /** Unity: `m_LocalKeywordMask`. Unity 2020.2 to 2021.1. */
  localKeywordMask?: number[];
  /** Unity: `m_GlobalKeywordMask`. Unity 2020.2 to 2021.1. */
  globalKeywordMask?: number[];
  /** Unity: `m_NameIndices`. Parameter, buffer and keyword names to `nameIndex`. */
  nameIndices: [string, number][];
  /** Unity: `m_Type`. 0 normal, 1 `UsePass`, 2 `GrabPass`. */
  type: number;
  /** Unity: `m_State`. */
  state: SerializedShaderStateFields;
  /** Unity: `m_ProgramMask`. */
  programMask: number;
  progVertex: SerializedProgramFields;
  progFragment: SerializedProgramFields;
  progGeometry: SerializedProgramFields;
  progHull: SerializedProgramFields;
  progDomain: SerializedProgramFields;
  /** Unity 2019.3 and later. */
  progRayTracing?: SerializedProgramFields;
  /** Unity: `m_HasInstancingVariant`. */
  hasInstancingVariant: boolean;
  /** Unity: `m_HasProceduralInstancingVariant`. */
  hasProceduralInstancingVariant: boolean;
  /** Unity: `m_UseName`. For a `UsePass`, the pass it names. */
  useName: string;
  /** Unity: `m_Name`. */
  name: string;
  /** Unity: `m_TextureName`. For a `GrabPass`, the texture it grabs into. */
  textureName: string;
  /** Unity: `m_Tags`. */
  tags: SerializedTagMap;
  /** Unity: `m_SerializedKeywordStateMask`. Unity 2021.2 to 2021.x. */
  serializedKeywordStateMask?: number[];
  /** Unity: `m_SerializedDynamicBranchKeywordMask`. Unity 6000.7 and later. */
  serializedDynamicBranchKeywordMask?: number[];
}

/** The friendly form of {@link SerializedSubShader}. */
export interface SerializedSubShaderFields {
  /** Unity: `m_Passes`. */
  passes: SerializedPassFields[];
  /** Unity: `m_Tags`. */
  tags: SerializedTagMap;
  /** Unity: `m_LOD`. */
  lod: number;
}

/** The friendly form of {@link SerializedProperty}: a property of the `Properties` block. */
export interface SerializedPropertyFields {
  /** Unity: `m_Name`. */
  name: string;
  /** Unity: `m_Description`. */
  description: string;
  /** Unity: `m_Attributes`. */
  attributes: string[];
  /** Unity: `m_Type`. 0 Color, 1 Vector, 2 Float, 3 Range, 4 Texture, 5 Int. */
  type: number;
  /** Unity: `m_Flags`. */
  flags: number;
  /** Unity: `m_DefValue[0]`. The default value; for a `Range`, `[default, min, max, 0]`. */
  "defValue[0]": number;
  /** Unity: `m_DefValue[1]`. */
  "defValue[1]": number;
  /** Unity: `m_DefValue[2]`. */
  "defValue[2]": number;
  /** Unity: `m_DefValue[3]`. */
  "defValue[3]": number;
  /** Unity: `m_DefTexture`, with its `m_DefaultName` and `m_TexDim`. */
  defTexture: { defaultName: string; texDim: number };
}

/** The friendly form of {@link SerializedShader}: the parsed ShaderLab. */
export interface SerializedShaderFields {
  /** Unity: `m_PropInfo`, with its `m_Props`. */
  propInfo: { props: SerializedPropertyFields[] };
  /** Unity: `m_SubShaders`. */
  subShaders: SerializedSubShaderFields[];
  /** Unity: `m_KeywordNames`. Unity 2021.2 and later. */
  keywordNames?: string[];
  /** Unity: `m_KeywordFlags`. Unity 2021.2 and later. */
  keywordFlags?: Uint8Array;
  /** Unity: `m_Name`. The shader's name, such as `"UAR/ShaderFixture"`. */
  name: string;
  /** Unity: `m_CustomEditorName`. */
  customEditorName: string;
  /** Unity: `m_FallbackName`. */
  fallbackName: string;
  /** Unity: `m_Dependencies`. The `Dependency` lines. */
  dependencies: { from: string; to: string }[];
  /** Unity: `m_CustomEditorForRenderPipelines`. Unity 2021.1 and later. */
  customEditorForRenderPipelines?: { customEditorName: string; renderPipelineType: string }[];
  /** Unity: `m_DisableNoSubshadersMessage`. */
  disableNoSubshadersMessage: boolean;
}

/** The friendly form of {@link Shader}. */
export interface ShaderFields extends NamedObjectFields {
  /**
   * Unity: `m_ParsedForm`. The parsed ShaderLab, whose `name` is the
   * shader's (`name`, `m_Name`, is empty).
   */
  parsedForm: SerializedShaderFields;
  /** The `ShaderCompilerPlatform` of each part of `compressedBlob`. */
  platforms: number[];
  /** One offset per platform; from Unity 2019.3 a list of them per platform. */
  offsets: number[] | number[][];
  /** As `offsets`. */
  compressedLengths: number[] | number[][];
  /** As `offsets`. */
  decompressedLengths: number[] | number[][];
  /** Every platform's compiled programs. */
  compressedBlob: Uint8Array;
  /** Unity 2021.3.12 to 2021.3.x, 2022.1.21 to 2022.1.x, and 2022.2 and later. */
  stageCounts?: number[];
  /** Unity: `m_Dependencies`. */
  dependencies: PPtr[];
  /** Unity: `m_NonModifiableTextures`. Property name to texture. */
  nonModifiableTextures: [string, PPtr][];
  /** Unity: `m_ShaderIsBaked`. */
  shaderIsBaked: boolean;
  /** Unity: `m_AssetGUID`. Unity 6000.0 and later. */
  assetGUID?: GUID;
  /** Unity: `m_AssetLocalIdentifierInFile`. Unity 6000.3 and later. */
  assetLocalIdentifierInFile?: bigint;
}

/**
 * A `Shader` as {@link ShaderFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toShaderFields(data: Shader): ShaderFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Texture2D

/** The friendly form of {@link GLTextureSettings}: how a texture is sampled. */
export interface GLTextureSettingsFields {
  /** Unity: `m_FilterMode`. 0 point, 1 bilinear, 2 trilinear. */
  filterMode: number;
  /** Unity: `m_Aniso`. */
  aniso: number;
  /** Unity: `m_MipBias`. */
  mipBias: number;
  /** Unity: `m_WrapMode`. Before Unity 2017.1. */
  wrapMode?: number;
  /** Unity: `m_WrapU`. Unity 2017.1 and later. */
  wrapU?: number;
  /** Unity: `m_WrapV`. Unity 2017.1 and later. */
  wrapV?: number;
  /** Unity: `m_WrapW`. Unity 2017.1 and later. */
  wrapW?: number;
}

/**
 * The friendly form of {@link Texture2DData}: the header, the image bytes
 * wherever they were stored, and the platform they were built for.
 */
export interface Texture2DFields extends TextureFields {
  /** Unity: `m_Width`. */
  width: number;
  /** Unity: `m_Height`. */
  height: number;
  /** Unity: `m_CompleteImageSize`. Bytes of image data, all mip levels. */
  completeImageSize: number;
  /** Unity: `m_MipsStripped`. Unity 2020.1 and later. */
  mipsStripped?: number;
  /**
   * Unity: `m_TextureFormat`. The number the file holds, which may be one
   * `TextureFormat` does not name.
   */
  format: TextureFormat;
  /** Unity: `m_MipMap`. Before Unity 5.2: whether there are mip levels at all. */
  mipMap?: boolean;
  /** Unity: `m_MipCount`. Unity 5.2 and later. */
  mipCount?: number;
  /** Unity: `m_IsReadable`. Unity 2.6 and later. */
  isReadable?: boolean;
  /** Unity: `m_IsPreProcessed`. Unity 2019.4.9 and later. */
  isPreProcessed?: boolean;
  /** Unity: `m_IgnoreMasterTextureLimit`. Unity 2019.3 to 2022.1. */
  ignoreMasterTextureLimit?: boolean;
  /** Unity: `m_IgnoreMipmapLimit`. Unity 2022.2 and later. */
  ignoreMipmapLimit?: boolean;
  /** Unity: `m_MipmapLimitGroupName`. Unity 2022.2 and later. */
  mipmapLimitGroupName?: string;
  /** Unity: `m_ReadAllowed`. Unity 3.0 to 5.4. */
  readAllowed?: boolean;
  /** Unity: `m_StreamingMipmaps`. Unity 2018.2 and later. */
  streamingMipmaps?: boolean;
  /** Unity: `m_StreamingMipmapsPriority`. Unity 2018.2 and later. */
  streamingMipmapsPriority?: number;
  /** Unity: `m_ImageCount`. */
  imageCount: number;
  /** Unity: `m_TextureDimension`. */
  textureDimension: number;
  /** Unity: `m_TextureSettings`. */
  textureSettings: GLTextureSettingsFields;
  /** Unity: `m_LightmapFormat`. Unity 3.0 and later. */
  lightmapFormat?: number;
  /** Unity: `m_ColorSpace`. Unity 3.5 and later. */
  colorSpace?: number;
  /** Unity: `m_PlatformBlob`. Unity 2020.2 and later: a view into the object's bytes (R7). */
  platformBlob?: Uint8Array;
  /**
   * Unity: `m_StreamData`. Unity 5.3 and later: the byte range of a resource
   * file holding the image when it is not inline (an empty `path` otherwise).
   */
  streamData?: StreamingInfo;
  /**
   * The image, every mip level, still encoded in `format`: Unity's inline
   * `image data` when it is not empty, and otherwise the `streamData` bytes
   * (see {@link Texture2DData.imageData}). A view, never a copy (R7).
   */
  imageData: Uint8Array;
  /**
   * The platform the object's file was built for; not a Texture2D field
   * (see {@link Texture2DData.platform}).
   */
  platform: BuildTarget;
}

/**
 * A `Texture2D` as {@link Texture2DFields}. Unity's inline `image data` is
 * not carried over on its own: `imageData` is it whenever it holds anything.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toTexture2DFields(data: Texture2DData): Texture2DFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Cubemap, Texture2DArray, Texture3D, CubemapArray

/**
 * The friendly form of {@link CubemapData}: the `Texture2D` fields of the six
 * faces, and the textures it was made from.
 */
export interface CubemapFields extends Texture2DFields {
  /** Unity: `m_SourceTextures`. Often null pointers in a build. */
  sourceTextures: PPtr[];
}

/**
 * A `Cubemap` as {@link CubemapFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toCubemapFields(data: CubemapData): CubemapFields {
  return renamed(data);
}

/**
 * The friendly form of {@link Texture3DData}: the header, the image bytes
 * wherever they were stored, and the platform they were built for.
 */
export interface Texture3DFields extends TextureFields {
  /** Unity: `m_ColorSpace`. */
  colorSpace: number;
  /**
   * Unity: `m_Format`. A `GraphicsFormat` value, not a `TextureFormat`; see
   * `textureFormatOfGraphicsFormat`.
   */
  format: number;
  /** Unity: `m_Width`. */
  width: number;
  /** Unity: `m_Height`. */
  height: number;
  /** Unity: `m_Depth`. Depth slices (Texture3D) or slices (Texture2DArray). */
  depth: number;
  /** Unity: `m_MipCount`. */
  mipCount: number;
  /** Unity: `m_DataSize`. Bytes of image data, all mip levels. */
  dataSize: number;
  /** Unity: `m_TextureSettings`. */
  textureSettings: GLTextureSettingsFields;
  /** Unity: `m_UsageMode`. Unity 2020.2 and later. */
  usageMode?: number;
  /** Unity: `m_IsReadable`. */
  isReadable: boolean;
  /**
   * Unity: `m_StreamData`. The byte range of a resource file holding the
   * image when it is not inline (an empty `path` otherwise).
   */
  streamData: StreamingInfo;
  /**
   * The image, every mip level, still encoded in `format`, wherever it was
   * stored (see {@link Texture3DData.imageData}). A view, never a copy (R7).
   */
  imageData: Uint8Array;
  /** The platform the object's file was built for; not a field of the class. */
  platform: BuildTarget;
}

/**
 * The friendly form of {@link Texture2DArrayData}: the {@link Texture3DFields}
 * of its slices, plus the mipmap limit fields of Unity 2023.2.
 */
export interface Texture2DArrayFields extends Texture3DFields {
  /** Unity: `m_MipsStripped`. Unity 2023.2 and later. */
  mipsStripped?: number;
  /** Unity: `m_IgnoreMipmapLimit`. Unity 2023.2 and later. */
  ignoreMipmapLimit?: boolean;
  /** Unity: `m_MipmapLimitGroupName`. Unity 2023.2 and later. */
  mipmapLimitGroupName?: string;
}

/**
 * A `Texture3D` as {@link Texture3DFields}. Unity's inline `image data` is
 * not carried over on its own: `imageData` is it whenever it holds anything.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toTexture3DFields(data: Texture3DData): Texture3DFields {
  // A byte count here, where VertexData's `m_DataSize` is the bytes.
  const { m_DataSize: dataSize, ...rest } = data;
  return { ...renamed(rest), dataSize };
}

/**
 * A `Texture2DArray` as {@link Texture2DArrayFields}, as
 * {@link toTexture3DFields} maps a `Texture3D`.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toTexture2DArrayFields(data: Texture2DArrayData): Texture2DArrayFields {
  // A byte count here, where VertexData's `m_DataSize` is the bytes.
  const { m_DataSize: dataSize, ...rest } = data;
  return { ...renamed(rest), dataSize };
}

/**
 * The friendly form of {@link CubemapArrayData}: the {@link Texture3DFields}
 * without a height, since the faces are square, and with a number of cubes in
 * place of a depth.
 */
export interface CubemapArrayFields extends Omit<Texture3DFields, "height" | "depth"> {
  /** Unity: `m_CubemapCount`. The number of cubes, six faces each. */
  cubemapCount: number;
}

/**
 * A `CubemapArray` as {@link CubemapArrayFields}, as {@link toTexture3DFields}
 * maps a `Texture3D`.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toCubemapArrayFields(data: CubemapArrayData): CubemapArrayFields {
  // A byte count here, where VertexData's `m_DataSize` is the bytes.
  const { m_DataSize: dataSize, ...rest } = data;
  return { ...renamed(rest), dataSize };
}

// ---------------------------------------------------------------------------
// Sprite

/** The friendly form of {@link AABB}: a bounding box, its centre and half its size. */
export interface AABBFields {
  /** Unity: `m_Center`. */
  center: Vector3;
  /** Unity: `m_Extent`. */
  extent: Vector3;
}

/** The friendly form of {@link SubMesh}: a run of a mesh's index buffer. */
export interface SubMeshFields {
  /** Byte offset of its first index in the index buffer. */
  firstByte: number;
  indexCount: number;
  /** Unity's `GfxPrimitiveType`: 0 is triangles. */
  topology: number;
  /** Unity 2017.3 and later. */
  baseVertex?: number;
  firstVertex: number;
  vertexCount: number;
  localAABB: AABBFields;
}

/** The friendly form of {@link VertexData}: a mesh's vertex streams. */
export interface VertexDataFields {
  /** Unity: `m_CurrentChannels`. Before Unity 2018.1. */
  currentChannels?: number;
  /** Unity: `m_VertexCount`. */
  vertexCount: number;
  /** Unity: `m_Channels`. */
  channels: ChannelInfo[];
  /**
   * Unity: `m_DataSize`, which despite its name holds the bytes: every stream,
   * one after the other, a view into the object's bytes (R7).
   */
  data: Uint8Array;
}

/** The friendly form of {@link SpriteRenderData}: the mesh and texture area a sprite draws. */
export interface SpriteRenderDataFields {
  texture: PPtr;
  /** Unity 5.2 and later: the alpha of a texture whose format has none. */
  alphaTexture?: PPtr;
  /** Unity 2019.1 and later. */
  secondaryTextures?: SecondarySpriteTexture[];
  /** Unity: `m_SubMeshes`. Unity 5.6 and later. */
  subMeshes?: SubMeshFields[];
  /** Unity: `m_IndexBuffer`. Unity 5.6 and later: `UInt16` indices, a view (R7). */
  indexBuffer?: Uint8Array;
  /** Unity: `m_VertexData`. Unity 5.6 and later. */
  vertexData?: VertexDataFields;
  /** Before Unity 5.6. */
  vertices?: SpriteVertex[];
  /** Before Unity 5.6. */
  indices?: number[];
  /** Unity: `m_Bindpose`. Unity 2018.1 and later. */
  bindpose?: Matrix4x4[];
  /** Unity: `m_SourceSkin`. Unity 2018.1 only. */
  sourceSkin?: BoneWeights4[];
  /** Unity: `m_BlendShapes`. Unity 6000.5 and later. */
  blendShapes?: BlendShapeData;
  /** The sprite's area in `texture`, in pixels from its bottom-left corner. */
  textureRect: Rectf;
  /** Where `textureRect` starts inside the sprite's `rect` (its trimmed margin). */
  textureRectOffset: Vector2;
  /** Unity 5.4.6 to 5.4.x, 5.5.3 to 5.5.x, and 5.6 and later. */
  atlasRectOffset?: Vector2;
  /** Packing flags (see {@link SpriteRenderData.settingsRaw}). */
  settingsRaw: number;
  /** Unity 4.5 and later. */
  uvTransform?: Vector4;
  /** Unity 2017.1 and later. */
  downscaleMultiplier?: number;
}

/** The friendly form of {@link Sprite}. */
export interface SpriteFields extends NamedObjectFields {
  /** Unity: `m_Rect`. The sprite's area in its source texture, from the bottom-left corner. */
  rect: Rectf;
  /** Unity: `m_Offset`. */
  offset: Vector2;
  /** Unity: `m_Border`. Unity 4.5 and later: the 9-slice border, left, bottom, right, top. */
  border?: Vector4;
  /** Unity: `m_PixelsToUnits`. */
  pixelsToUnits: number;
  /** Unity: `m_Pivot`. Unity 5.4.1p3 and later; the centre (0.5, 0.5) before. */
  pivot?: Vector2;
  /** Unity: `m_Extrude`. */
  extrude: number;
  /** Unity: `m_IsPolygon`. Unity 5.3 to 6000.4. */
  isPolygon?: boolean;
  /**
   * Unity: `m_RenderDataKey`. Unity 2017.1 and later: the key of the sprite's
   * render data in its atlas' `renderDataMap`.
   */
  renderDataKey?: [GUID, bigint];
  /** Unity: `m_AtlasTags`. Unity 2017.1 and later. */
  atlasTags?: string[];
  /** Unity: `m_SpriteAtlas`. Unity 2017.1 and later: a null pointer when not packed. */
  spriteAtlas?: PPtr;
  /** Unity: `m_RD`. */
  renderData: SpriteRenderDataFields;
  /** Unity: `m_PhysicsShape`. Unity 2017.1 and later: one outline per shape, in units. */
  physicsShape?: Vector2[][];
  /** Unity: `m_Bones`. Unity 2018.1 and later. */
  bones?: SpriteBone[];
  /** Unity: `m_ScriptableObjects`. Unity 2023.1 and later. */
  scriptableObjects?: PPtr[];
}

/**
 * A `Sprite` as {@link SpriteFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toSpriteFields(data: Sprite): SpriteFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// SpriteAtlas

/**
 * The friendly form of {@link SpriteInstanceData}: a packed sprite as a Unity
 * 6000.6 atlas holds it.
 */
export interface SpriteInstanceDataFields {
  /** The sprite's name, a `Sprite`'s `name`. */
  spriteName: string;
  /** The sprite's area in its source texture, in pixels from the bottom-left corner. */
  rect: Rectf;
  /** The 9-slice border, left, bottom, right, top. */
  border: Vector4;
  pivot: Vector2;
  pixelsToUnits: number;
  /** Unity: `m_IndexFormat`. Of `indexBuffer`: 0 is `UInt16`, 1 is `UInt32`. */
  indexFormat: number;
  /** Unity: `m_SubMeshes`. */
  subMeshes: SubMeshFields[];
  /** Unity: `m_IndexBuffer`. The indices, as `indexFormat` says, a view (R7). */
  indexBuffer: Uint8Array;
  /** Unity: `m_VertexData`. */
  vertexData: VertexDataFields;
  /** Unity: `m_Bindpose`. */
  bindpose: Matrix4x4[];
  /** Unity: `m_BlendShapes`. */
  blendShapes: BlendShapeData;
  spriteBones: SpriteBone[];
  /** One outline per shape, in units. */
  physicsShape: Vector2[][];
}

/** The friendly form of {@link SpriteAtlasData}: where one packed sprite sits in its atlas. */
export interface SpriteAtlasDataFields extends Omit<SpriteAtlasData, "*spriteInstanceData"> {
  /** Unity: `*spriteInstanceData`. Unity 6000.6 and later: the packed sprite. */
  spriteInstanceData?: SpriteInstanceDataFields;
}

/** The friendly form of {@link SpriteAtlas}. */
export interface SpriteAtlasFields extends NamedObjectFields {
  /** Unity: `m_PackedSprites`. Before Unity 6000.6. */
  packedSprites?: PPtr[];
  /**
   * Unity: `m_PackedSpriteNamesToIndex`. Before Unity 6000.6: the names of
   * `packedSprites`, in the same order.
   */
  packedSpriteNamesToIndex?: string[];
  /**
   * Unity: `m_RenderDataMap`. A packed sprite's `renderDataKey` to where it
   * sits in the atlas.
   */
  renderDataMap: [[GUID, bigint], SpriteAtlasDataFields][];
  /** Unity: `m_Tag`. */
  tag: string;
  /** Unity: `m_IsVariant`. */
  isVariant: boolean;
  /** Unity: `m_Guid`. Unity 6000.5 and later. */
  guid?: GUID;
}

/**
 * A `SpriteAtlas` as {@link SpriteAtlasFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toSpriteAtlasFields(data: SpriteAtlas): SpriteAtlasFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// AudioClip, VideoClip

/** The friendly form of {@link StreamedResource}: a byte range of a resource file. */
export interface StreamedResourceFields {
  /** Unity: `m_Source`. The resource file; `""` when there is none. */
  source: string;
  /** Unity: `m_Offset`. */
  offset: number;
  /** Unity: `m_Size`. */
  size: number;
}

/** The friendly form of {@link AudioClipData}. */
export interface AudioClipFields extends NamedObjectFields {
  /** Unity: `m_Format`. Before Unity 5.0. */
  format?: number;
  /** Unity: `m_Type`. Before Unity 5.0: an FMOD sound type. */
  type?: number;
  /** Unity: `m_3D`. Before Unity 5.0. */
  is3D?: boolean;
  /** Unity: `m_UseHardware`. Before Unity 5.0. */
  useHardware?: boolean;
  /** Unity: `m_Stream`. Before Unity 5.0. */
  stream?: number;
  /** Unity: `m_Size`. Before Unity 5.0, streamed only: the sound's byte count. */
  size?: number;
  /** Unity: `m_Offset`. Before Unity 5.0, streamed only: where it starts in the `.resS`. */
  offset?: number;
  /** Unity: `m_LoadType`. Unity 5.0 and later. */
  loadType?: number;
  /** Unity: `m_Channels`. Unity 5.0 and later. */
  channels?: number;
  /** Unity: `m_Frequency`. Unity 5.0 and later. */
  frequency?: number;
  /** Unity: `m_BitsPerSample`. Unity 5.0 and later. */
  bitsPerSample?: number;
  /** Unity: `m_Length`. Unity 5.0 and later: seconds. */
  length?: number;
  /** Unity: `m_IsTrackerFormat`. Unity 5.0 and later. */
  isTrackerFormat?: boolean;
  /** Unity: `m_Ambisonic`. Unity 2017.1 and later. */
  ambisonic?: boolean;
  /** Unity: `m_SubsoundIndex`. Unity 5.0 and later. */
  subsoundIndex?: number;
  /** Unity: `m_PreloadAudioData`. Unity 5.0 and later. */
  preloadAudioData?: boolean;
  /** Unity: `m_LoadInBackground`. Unity 5.0 and later. */
  loadInBackground?: boolean;
  /** Unity: `m_Legacy3D`. Unity 5.0 and later. */
  legacy3D?: boolean;
  /** Unity: `m_Resource`. Unity 5.0 and later: where the sound is. */
  resource?: StreamedResourceFields;
  /**
   * Unity: `m_CompressionFormat`. Unity 5.0 and later: upstream's
   * `AudioCompressionFormat` (0 PCM, 1 Vorbis, ...).
   */
  compressionFormat?: number;
  /**
   * The sound, still encoded (usually FSB5), wherever it was stored; before
   * Unity 5.0 it is Unity's inline `m_AudioData` when there is one (see
   * {@link AudioClipData.audioData}). A view, never a copy (R7).
   */
  audioData: Uint8Array;
}

/**
 * An `AudioClip` as {@link AudioClipFields}. Unity's pre-5.0 inline
 * `m_AudioData` is not carried over on its own: `audioData` is it then.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAudioClipFields(data: AudioClipData): AudioClipFields {
  return renamed(data);
}

/** The friendly form of {@link VideoClipData}. */
export interface VideoClipFields extends NamedObjectFields {
  /** Unity: `m_OriginalPath`. The asset's path in the editor project. */
  originalPath: string;
  /** Unity: `m_ProxyWidth`. */
  proxyWidth: number;
  /** Unity: `m_ProxyHeight`. */
  proxyHeight: number;
  /** Unity: `Width`. */
  width: number;
  /** Unity: `Height`. */
  height: number;
  /** Unity: `m_PixelAspecRatioNum` (sic). Unity 2017.2 and later. */
  pixelAspectRatioNum?: number;
  /** Unity: `m_PixelAspecRatioDen` (sic). Unity 2017.2 and later. */
  pixelAspectRatioDen?: number;
  /** Unity: `m_FrameRate`. */
  frameRate: number;
  /** Unity: `m_FrameCount`, a `UInt64` (D9). */
  frameCount: bigint;
  /** Unity: `m_Format`. */
  format: number;
  /** Unity: `m_AudioChannelCount`. One per audio track. */
  audioChannelCount: number[];
  /** Unity: `m_AudioSampleRate`. One per audio track. */
  audioSampleRate: number[];
  /** Unity: `m_AudioLanguage`. One per audio track. */
  audioLanguage: string[];
  /** Unity: `m_VideoShaders`. Unity 2020.1 and later. */
  videoShaders?: PPtr[];
  /** Unity: `m_ExternalResources`. Where the video is. */
  externalResources: StreamedResourceFields;
  /** Unity: `m_HasSplitAlpha`. */
  hasSplitAlpha: boolean;
  /** Unity: `m_sRGB`. Unity 2019.2 and later. */
  sRGB?: boolean;
  /**
   * The video, still encoded (the imported file, or the editor's transcode;
   * see {@link VideoClipData.videoData}). A view, never a copy (R7).
   */
  videoData: Uint8Array;
}

/**
 * A `VideoClip` as {@link VideoClipFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toVideoClipFields(data: VideoClipData): VideoClipFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Font, MovieTexture

/** The friendly form of {@link Font}. */
export interface FontFields extends NamedObjectFields {
  /** Unity: `m_AsciiStartOffset`. */
  asciiStartOffset: number;
  /** Unity: `m_FontCountX`. Unity 3.4 to 3.5. */
  fontCountX?: number;
  /** Unity: `m_FontCountY`. Unity 3.4 to 3.5. */
  fontCountY?: number;
  /** Unity: `m_Kerning`. Before Unity 5.3; renamed `tracking` there. */
  kerning?: number;
  /** Unity: `m_Tracking`. Unity 5.3 and later. */
  tracking?: number;
  /** Unity: `m_LineSpacing`. */
  lineSpacing: number;
  /** Unity: `m_PerCharacterKerning`. Unity 3.4 to 3.5: `[character, kerning]`. */
  perCharacterKerning?: [number, number][];
  /** Unity: `m_CharacterSpacing`. Unity 4.0 and later. */
  characterSpacing?: number;
  /** Unity: `m_CharacterPadding`. Unity 4.0 and later. */
  characterPadding?: number;
  /** Unity: `m_ConvertCase`. */
  convertCase: number;
  /** Unity: `m_DefaultMaterial`. */
  defaultMaterial: PPtr;
  /** Unity: `m_CharacterRects`. */
  characterRects: CharacterInfo[];
  /** Unity: `m_Texture`. */
  texture: PPtr;
  /** Unity: `m_KerningValues`. `[[first character, second character], kerning]`. */
  kerningValues: [[number, number], number][];
  /** Unity: `m_GridFont`. Unity 3.4 to 3.5. */
  gridFont?: boolean;
  /** Unity: `m_PixelScale`. Unity 4.0 and later. */
  pixelScale?: number;
  /** Unity: `m_FontData`. The TrueType / OpenType file, a view into the object's bytes (R7). */
  fontData: Uint8Array;
  /** Unity: `m_FontSize`. */
  fontSize: number;
  /** Unity: `m_Ascent`. */
  ascent: number;
  /** Unity: `m_Descent`. Unity 5.4 and later. */
  descent?: number;
  /** Unity: `m_DefaultStyle`. */
  defaultStyle: number;
  /** Unity: `m_FontNames`. */
  fontNames: string[];
  /** Unity: `m_FallbackFonts`. Unity 4.0 and later. */
  fallbackFonts?: PPtr[];
  /** Unity: `m_FontRenderingMode`. Unity 4.0 and later. */
  fontRenderingMode?: number;
  /** Unity: `m_UseLegacyBoundsCalculation`. Some releases of 5.6 to 2017.3, and 2018.1+. */
  useLegacyBoundsCalculation?: boolean;
  /** Unity: `m_ShouldRoundAdvanceValue`. Unity 2018.1 and later. */
  shouldRoundAdvanceValue?: boolean;
}

/**
 * A `Font` as {@link FontFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toFontFields(data: Font): FontFields {
  return renamed(data);
}

/** The friendly form of {@link MovieTexture}. */
export interface MovieTextureFields extends TextureFields {
  /** Unity: `m_Loop`. Before Unity 2019.3. */
  loop?: boolean;
  /** Unity: `m_AudioClip`. Before Unity 2019.3: the clip that plays with the movie. */
  audioClip?: PPtr;
  /** Unity: `m_MovieData`. Before Unity 2019.3: the Ogg Theora file, a view (R7). */
  movieData?: Uint8Array;
  /** Unity: `m_ColorSpace`. Unity 3.5 to 2019.2. */
  colorSpace?: number;
}

/**
 * A `MovieTexture` as {@link MovieTextureFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toMovieTextureFields(data: MovieTexture): MovieTextureFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Mesh

/** The friendly form of {@link MinMaxAABB}: a box by its corners. */
export interface MinMaxAABBFields {
  /** Unity: `m_Min`. */
  min: Vector3;
  /** Unity: `m_Max`. */
  max: Vector3;
}

/** The friendly form of {@link PackedFloatVector}: floats packed into `bitSize` bits each. */
export interface PackedFloatVectorFields {
  /** Unity: `m_NumItems`. */
  numItems: number;
  /** Unity: `m_Range`. */
  range: number;
  /** Unity: `m_Start`. */
  start: number;
  /** Unity: `m_Data`. The packed bits, a view (R7). */
  data: Uint8Array;
  /** Unity: `m_BitSize`. */
  bitSize: number;
}

/** The friendly form of {@link PackedIntVector}: integers packed into `bitSize` bits each. */
export interface PackedIntVectorFields {
  /** Unity: `m_NumItems`. */
  numItems: number;
  /** Unity: `m_Data`. The packed bits, a view (R7). */
  data: Uint8Array;
  /** Unity: `m_BitSize`. */
  bitSize: number;
}

/** The friendly form of {@link CompressedMesh}: a mesh built with mesh compression. */
export interface CompressedMeshFields {
  /** Unity: `m_Vertices`. */
  vertices: PackedFloatVectorFields;
  /** Unity: `m_UV`. */
  uv: PackedFloatVectorFields;
  /** Unity: `m_Normals`. */
  normals: PackedFloatVectorFields;
  /** Unity: `m_Tangents`. */
  tangents: PackedFloatVectorFields;
  /** Unity: `m_Weights`. */
  weights: PackedIntVectorFields;
  /** Unity: `m_NormalSigns`. */
  normalSigns: PackedIntVectorFields;
  /** Unity: `m_TangentSigns`. */
  tangentSigns: PackedIntVectorFields;
  /** Unity: `m_FloatColors`. */
  floatColors: PackedFloatVectorFields;
  /** Unity: `m_BoneIndices`. */
  boneIndices: PackedIntVectorFields;
  /** Unity: `m_Triangles`. */
  triangles: PackedIntVectorFields;
  /** Unity: `m_UVInfo`. The UV channels' layout in `uv` (see {@link CompressedMesh.m_UVInfo}). */
  uvInfo: number;
}

/** The friendly form of {@link MeshLodInfo}: a mesh's levels of detail. */
export interface MeshLodInfoFields {
  /** Unity: `m_LodSelectionCurve`. */
  lodSelectionCurve: {
    /** Unity: `m_LodSlope`. */
    lodSlope: number;
    /** Unity: `m_LodBias`. */
    lodBias: number;
  };
  /** Unity: `m_NumLevels`. */
  numLevels: number;
  /** Unity: `m_SubMeshes`. One per submesh. */
  subMeshes: {
    /** Unity: `m_Levels`. Its index range at each level. */
    levels: {
      /** Unity: `m_IndexStart`. */
      indexStart: number;
      /** Unity: `m_IndexCount`. */
      indexCount: number;
    }[];
  }[];
}

/**
 * The friendly form of {@link MeshData}: the fields of a `Mesh`, and its
 * vertices and triangles decoded (the fields after `streamData`).
 */
export interface MeshFields extends NamedObjectFields {
  /** Unity: `m_SubMeshes`. */
  subMeshes: SubMeshFields[];
  /** Unity: `m_Shapes`. The blend shapes. */
  shapes: BlendShapeData;
  /** Unity: `m_BindPose`. */
  bindPose: Matrix4x4[];
  /** Unity: `m_BoneNameHashes`. */
  boneNameHashes: number[];
  /** Unity: `m_RootBoneNameHash`. */
  rootBoneNameHash: number;
  /** Unity: `m_BonesAABB`. */
  bonesAABB: MinMaxAABBFields[];
  /** Unity: `m_VariableBoneCountWeights`. */
  variableBoneCountWeights: {
    /** Unity: `m_Data`. */
    data: number[];
  };
  /** Unity: `m_MeshCompression`. 0 off, 1 low, 2 medium, 3 high. */
  meshCompression: number;
  /** Unity: `m_IsReadable`. */
  isReadable: boolean;
  /** Unity: `m_KeepVertices`. */
  keepVertices: boolean;
  /** Unity: `m_KeepIndices`. */
  keepIndices: boolean;
  /** Unity: `m_IndexFormat`. 0: `UInt16` indices; 1: `UInt32`. */
  indexFormat: number;
  /** Unity: `m_IndexBuffer`. The indices in `indexFormat`, a view (R7). */
  indexBuffer: Uint8Array;
  /** Unity: `m_VertexData`. */
  vertexData: VertexDataFields;
  /** Unity: `m_CompressedMesh`. */
  compressedMesh: CompressedMeshFields;
  /** Unity: `m_LocalAABB`. */
  localAABB: AABBFields;
  /** Unity: `m_MeshUsageFlags`. Before Unity 6000.6. */
  meshUsageFlags?: number;
  /** Unity: `m_CookingOptions`. Unity 2022.1 and later. */
  cookingOptions?: number;
  /** Unity: `m_PreBakeConvexCollisionMesh`. Unity 6000.6 and later. */
  preBakeConvexCollisionMesh?: boolean;
  /** Unity: `m_PreBakeTriangleCollisionMesh`. Unity 6000.6 and later. */
  preBakeTriangleCollisionMesh?: boolean;
  /** Unity: `m_BakedConvexCollisionMesh`. A view (R7). */
  bakedConvexCollisionMesh: Uint8Array;
  /** Unity: `m_BakedTriangleCollisionMesh`. A view (R7). */
  bakedTriangleCollisionMesh: Uint8Array;
  /** Unity: `m_MeshMetrics[0]`. */
  "meshMetrics[0]": number;
  /** Unity: `m_MeshMetrics[1]`. */
  "meshMetrics[1]": number;
  /**
   * Unity: `m_StreamData`. The byte range of a resource file holding the
   * vertex data when it is not inline (an empty `path` otherwise).
   */
  streamData: StreamingInfo;
  /** Unity: `m_MeshLodInfo`. Unity 6000.2 and later. */
  meshLodInfo?: MeshLodInfoFields;
  /** Not a Mesh field: the vertex count (see {@link MeshData.vertexCount}). */
  vertexCount: number;
  /** Not a Mesh field: positions (see {@link MeshData.vertices}). */
  vertices?: Float32Array;
  /** Not a Mesh field: normals (see {@link MeshData.normals}). */
  normals?: Float32Array;
  /** Not a Mesh field: tangents (see {@link MeshData.tangents}). */
  tangents?: Float32Array;
  /** Not a Mesh field: RGBA colours (see {@link MeshData.colors}). */
  colors?: Float32Array;
  /** Not a Mesh field: UV0 to UV7 (see {@link MeshData.uv}). */
  uv: (Float32Array | undefined)[];
  /** Not a Mesh field: bone weights per vertex (see {@link MeshData.skin}). */
  skin?: VertexBoneWeights[];
  /** Not a Mesh field: each submesh's triangles (see {@link MeshData.indices}). */
  indices: Uint32Array[];
}

/**
 * A `Mesh` as {@link MeshFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toMeshFields(data: MeshData): MeshFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Animator, AnimatorController, AnimatorOverrideController, Avatar (#303)

/** The friendly form of {@link ValueConstant}. */
export interface ValueConstantFields {
  /** Unity: `m_ID`. The CRC32 of the parameter's name. */
  id: number;
  /**
   * Unity: `m_Type`. The value's type (Unity's `ValueType`): 1 float, 3 int, 4 bool, 9 trigger, ...
   */
  type: number;
  /** Unity: `m_Index`. The value's index in the `ValueArray` array of its type. */
  index: number;
}

/** The friendly form of {@link ValueArrayConstant}. */
export interface ValueArrayConstantFields {
  /** Unity: `m_ValueArray`. */
  valueArray: ValueConstantFields[];
}

/** The friendly form of {@link SkeletonMaskElement}. */
export interface SkeletonMaskElementFields {
  /** Unity: `m_PathHash`. */
  pathHash: number;
  /** Unity: `m_Weight`. */
  weight: number;
}

/** The friendly form of {@link SkeletonMask}. */
export interface SkeletonMaskFields {
  /** Unity: `m_Data`. */
  data: SkeletonMaskElementFields[];
}

/** The friendly form of {@link LayerConstant}. */
export interface LayerConstantFields {
  /** Unity: `m_StateMachineIndex`. */
  stateMachineIndex: number;
  /** Unity: `m_StateMachineSynchronizedLayerIndex`. */
  stateMachineSynchronizedLayerIndex: number;
  /** Unity: `m_BodyMask`. */
  bodyMask: HumanPoseMask;
  /** Unity: `m_SkeletonMask`. */
  skeletonMask: OffsetPtr<SkeletonMaskFields>;
  /** Unity: `m_Binding`. */
  binding: number;
  /**
   * Unity: `(int&)m_LayerBlendingMode`. Unity's `AnimatorLayerBlendingMode`, 0 override, 1
   * additive. The key is Unity's own node name, cast included, as `readTypeTree()` gives it.
   */
  layerBlendingMode: number;
  /** Unity: `m_DefaultWeight`. */
  defaultWeight: number;
  /** Unity: `m_IKPass`. */
  ikPass: boolean;
  /** Unity: `m_SyncedLayerAffectsTiming`. */
  syncedLayerAffectsTiming: boolean;
}

/** The friendly form of {@link ConditionConstant}. */
export interface ConditionConstantFields {
  /**
   * Unity: `m_ConditionMode`. Unity's `AnimatorConditionMode`: 1 if, 2 if not, 3 greater, 4 less, 6
   * equals, 7 not equal.
   */
  conditionMode: number;
  /** Unity: `m_EventID`. The parameter, as the CRC32 of its name. */
  eventID: number;
  /** Unity: `m_EventThreshold`. */
  eventThreshold: number;
  /** Unity: `m_ExitTime`. */
  exitTime: number;
}

/** The friendly form of {@link TransitionConstant}. */
export interface TransitionConstantFields {
  /** Unity: `m_ConditionConstantArray`. */
  conditionConstantArray: OffsetPtr<ConditionConstantFields>[];
  /** Unity: `m_DestinationState`. */
  destinationState: number;
  /** Unity: `m_FullPathID`. */
  fullPathID: number;
  /** Unity: `m_ID`. */
  id: number;
  /** Unity: `m_UserID`. */
  userID: number;
  /** Unity: `m_TransitionDuration`. */
  transitionDuration: number;
  /** Unity: `m_TransitionOffset`. */
  transitionOffset: number;
  /** Unity: `m_ExitTime`. */
  exitTime: number;
  /** Unity: `m_HasExitTime`. */
  hasExitTime: boolean;
  /** Unity: `m_HasFixedDuration`. */
  hasFixedDuration: boolean;
  /** Unity: `m_InterruptionSource`. Unity's `TransitionInterruptionSource`. */
  interruptionSource: number;
  /** Unity: `m_OrderedInterruption`. */
  orderedInterruption: boolean;
  /** Unity: `m_CanTransitionToSelf`. */
  canTransitionToSelf: boolean;
}

/** The friendly form of {@link MotionNeighborList}. */
export interface MotionNeighborListFields {
  /** Unity: `m_NeighborArray`. */
  neighborArray: number[];
}

/** The friendly form of {@link Blend2dDataConstant}. */
export interface Blend2dDataConstantFields {
  /** Unity: `m_ChildPositionArray`. */
  childPositionArray: Vector2[];
  /** Unity: `m_ChildMagnitudeArray`. */
  childMagnitudeArray: number[];
  /** Unity: `m_ChildPairVectorArray`. */
  childPairVectorArray: Vector2[];
  /** Unity: `m_ChildPairAvgMagInvArray`. */
  childPairAvgMagInvArray: number[];
  /** Unity: `m_ChildNeighborListArray`. */
  childNeighborListArray: MotionNeighborListFields[];
}

/** The friendly form of {@link Blend1dDataConstant}. */
export interface Blend1dDataConstantFields {
  /** Unity: `m_ChildThresholdArray`. */
  childThresholdArray: number[];
}

/** The friendly form of {@link BlendDirectDataConstant}. */
export interface BlendDirectDataConstantFields {
  /** Unity: `m_ChildBlendEventIDArray`. */
  childBlendEventIDArray: number[];
  /** Unity: `m_NormalizedBlendValues`. */
  normalizedBlendValues: boolean;
}

/** The friendly form of {@link BlendTreeNodeConstant}. */
export interface BlendTreeNodeConstantFields {
  /**
   * Unity: `m_BlendType`. Unity's `BlendTreeType`: 0 1D, 1 2D simple directional, 2 freeform
   * directional, ...
   */
  blendType: number;
  /** Unity: `m_BlendEventID`. */
  blendEventID: number;
  /** Unity: `m_BlendEventYID`. */
  blendEventYID: number;
  /** Unity: `m_ChildIndices`. */
  childIndices: number[];
  /** Unity: `m_Blend1dData`. */
  blend1dData: OffsetPtr<Blend1dDataConstantFields>;
  /** Unity: `m_Blend2dData`. */
  blend2dData: OffsetPtr<Blend2dDataConstantFields>;
  /** Unity: `m_BlendDirectData`. */
  blendDirectData: OffsetPtr<BlendDirectDataConstantFields>;
  /** Unity: `m_ClipID`. The clip's index in the controller's `m_AnimationClips`, for a leaf. */
  clipID: number;
  /** Unity: `m_Duration`. */
  duration: number;
  /** Unity: `m_CycleOffset`. */
  cycleOffset: number;
  /** Unity: `m_Mirror`. */
  mirror: boolean;
}

/** The friendly form of {@link BlendTreeConstant}. */
export interface BlendTreeConstantFields {
  /** Unity: `m_NodeArray`. */
  nodeArray: OffsetPtr<BlendTreeNodeConstantFields>[];
}

/** The friendly form of {@link StateConstant}. */
export interface StateConstantFields {
  /** Unity: `m_TransitionConstantArray`. */
  transitionConstantArray: OffsetPtr<TransitionConstantFields>[];
  /** Unity: `m_BlendTreeConstantIndexArray`. */
  blendTreeConstantIndexArray: number[];
  /** Unity: `m_BlendTreeConstantArray`. */
  blendTreeConstantArray: OffsetPtr<BlendTreeConstantFields>[];
  /** Unity: `m_NameID`. */
  nameID: number;
  /** Unity: `m_PathID`. */
  pathID: number;
  /** Unity: `m_FullPathID`. */
  fullPathID: number;
  /** Unity: `m_TagID`. */
  tagID: number;
  /** Unity: `m_SpeedParamID`. */
  speedParamID: number;
  /** Unity: `m_MirrorParamID`. */
  mirrorParamID: number;
  /** Unity: `m_CycleOffsetParamID`. */
  cycleOffsetParamID: number;
  /** Unity: `m_TimeParamID`. */
  timeParamID: number;
  /** Unity: `m_Speed`. */
  speed: number;
  /** Unity: `m_CycleOffset`. */
  cycleOffset: number;
  /** Unity: `m_IKOnFeet`. */
  ikOnFeet: boolean;
  /** Unity: `m_WriteDefaultValues`. */
  writeDefaultValues: boolean;
  /** Unity: `m_Loop`. */
  loop: boolean;
  /** Unity: `m_Mirror`. */
  mirror: boolean;
}

/** The friendly form of {@link SelectorTransitionConstant}. */
export interface SelectorTransitionConstantFields {
  /** Unity: `m_Destination`. */
  destination: number;
  /** Unity: `m_ConditionConstantArray`. */
  conditionConstantArray: OffsetPtr<ConditionConstantFields>[];
}

/** The friendly form of {@link SelectorStateConstant}. */
export interface SelectorStateConstantFields {
  /** Unity: `m_TransitionConstantArray`. */
  transitionConstantArray: OffsetPtr<SelectorTransitionConstantFields>[];
  /** Unity: `m_FullPathID`. */
  fullPathID: number;
  /** Unity: `m_IsEntry`. */
  isEntry: boolean;
}

/** The friendly form of {@link StateMachineConstant}. */
export interface StateMachineConstantFields {
  /** Unity: `m_StateConstantArray`. */
  stateConstantArray: OffsetPtr<StateConstantFields>[];
  /** Unity: `m_AnyStateTransitionConstantArray`. */
  anyStateTransitionConstantArray: OffsetPtr<TransitionConstantFields>[];
  /** Unity: `m_SelectorStateConstantArray`. */
  selectorStateConstantArray: OffsetPtr<SelectorStateConstantFields>[];
  /** Unity: `m_DefaultState`. */
  defaultState: number;
  /** Unity: `m_SynchronizedLayerCount`. */
  synchronizedLayerCount: number;
  /** Unity: `m_EvaluateTransitionsOnStart`. Unity 6000.4 and later. */
  evaluateTransitionsOnStart?: boolean;
}

/** The friendly form of {@link ValueArray}. */
export interface ValueArrayFields {
  /** Unity: `m_PositionValues`. */
  positionValues: Vector3[];
  /** Unity: `m_QuaternionValues`. */
  quaternionValues: Vector4[];
  /** Unity: `m_ScaleValues`. */
  scaleValues: Vector3[];
  /** Unity: `m_FloatValues`. */
  floatValues: number[];
  /** Unity: `m_IntValues`. */
  intValues: number[];
  /** Unity: `m_BoolValues`. */
  boolValues: boolean[];
  /**
   * Unity: `m_EntityIdValues`. Unity 6000.2 and later. Each an `EntityId`: an `Int32` in 6000.2
   * to 6000.4, a `UInt64` (`bigint`) from 6000.5 (see {@link readAnimatorController}).
   */
  entityIdValues?: number[] | bigint[];
}

/** The friendly form of {@link ControllerConstant}. */
export interface ControllerConstantFields {
  /** Unity: `m_LayerArray`. */
  layerArray: OffsetPtr<LayerConstantFields>[];
  /** Unity: `m_StateMachineArray`. */
  stateMachineArray: OffsetPtr<StateMachineConstantFields>[];
  /** Unity: `m_Values`. The parameters. */
  values: OffsetPtr<ValueArrayConstantFields>;
  /** Unity: `m_DefaultValues`. */
  defaultValues: OffsetPtr<ValueArrayFields>;
}

/** The friendly form of {@link StateKey}. */
export interface StateKeyFields {
  /** Unity: `m_StateID`. */
  stateID: number;
  /** Unity: `m_LayerIndex`. */
  layerIndex: number;
}

/** The friendly form of {@link StateRange}. */
export interface StateRangeFields {
  /** Unity: `m_StartIndex`. */
  startIndex: number;
  /** Unity: `m_Count`. */
  count: number;
}

/** The friendly form of {@link StateMachineBehaviourVectorDescription}. */
export interface StateMachineBehaviourVectorDescriptionFields {
  /** Unity: `m_StateMachineBehaviourRanges`. */
  stateMachineBehaviourRanges: [StateKeyFields, StateRangeFields][];
  /**
   * Unity: `m_StateMachineBehaviourIndices`. Indices into the controller's
   * `m_StateMachineBehaviours`.
   */
  stateMachineBehaviourIndices: number[];
}

/** The friendly form of {@link SkeletonNode}. */
export interface SkeletonNodeFields {
  /** Unity: `m_ParentId`. The parent's index in the skeleton; -1 for the root. */
  parentId: number;
  /** Unity: `m_AxesId`. The bone's index in `m_AxesArray`; -1 for none. */
  axesId: number;
}

/** The friendly form of {@link Limit}. */
export interface LimitFields {
  /** Unity: `m_Min`. */
  min: Vector3;
  /** Unity: `m_Max`. */
  max: Vector3;
}

/** The friendly form of {@link Axes}. */
export interface AxesFields {
  /** Unity: `m_PreQ`. */
  preQ: Vector4;
  /** Unity: `m_PostQ`. */
  postQ: Vector4;
  /** Unity: `m_Sgn`. */
  sgn: Vector3;
  /** Unity: `m_Limit`. */
  limit: LimitFields;
  /** Unity: `m_Length`. */
  length: number;
  /** Unity: `m_Type`. */
  type: number;
}

/** The friendly form of {@link Skeleton}. */
export interface SkeletonFields {
  /** Unity: `m_Node`. */
  node: SkeletonNodeFields[];
  /** Unity: `m_ID`. Each bone's path hash, as `m_TOS` keys it. */
  id: number[];
  /** Unity: `m_AxesArray`. */
  axesArray: AxesFields[];
}

/** The friendly form of {@link SkeletonPose}. */
export interface SkeletonPoseFields {
  /** Unity: `m_X`. */
  x: XForm[];
}

/** The friendly form of {@link Hand}. */
export interface HandFields {
  /**
   * Unity: `m_HandBoneIndex`. One skeleton index per finger bone; -1 for a bone the avatar lacks.
   */
  handBoneIndex: number[];
}

/** The friendly form of {@link Human}. */
export interface HumanFields {
  /** Unity: `m_RootX`. */
  rootX: XForm;
  /** Unity: `m_Skeleton`. */
  skeleton: OffsetPtr<SkeletonFields>;
  /** Unity: `m_SkeletonPose`. */
  skeletonPose: OffsetPtr<SkeletonPoseFields>;
  /** Unity: `m_LeftHand`. */
  leftHand: OffsetPtr<HandFields>;
  /** Unity: `m_RightHand`. */
  rightHand: OffsetPtr<HandFields>;
  /**
   * Unity: `m_HumanBoneIndex`. One skeleton index per human bone; -1 for a bone the avatar lacks.
   */
  humanBoneIndex: number[];
  /** Unity: `m_HumanBoneMass`. */
  humanBoneMass: number[];
  /** Unity: `m_Scale`. */
  scale: number;
  /** Unity: `m_ArmTwist`. */
  armTwist: number;
  /** Unity: `m_ForeArmTwist`. */
  foreArmTwist: number;
  /** Unity: `m_UpperLegTwist`. */
  upperLegTwist: number;
  /** Unity: `m_LegTwist`. */
  legTwist: number;
  /** Unity: `m_ArmStretch`. */
  armStretch: number;
  /** Unity: `m_LegStretch`. */
  legStretch: number;
  /** Unity: `m_FeetSpacing`. */
  feetSpacing: number;
  /** Unity: `m_HasLeftHand`. */
  hasLeftHand: boolean;
  /** Unity: `m_HasRightHand`. */
  hasRightHand: boolean;
  /** Unity: `m_HasTDoF`. */
  hasTDoF: boolean;
}

/** The friendly form of {@link AvatarConstant}. */
export interface AvatarConstantFields {
  /** Unity: `m_AvatarSkeleton`. */
  avatarSkeleton: OffsetPtr<SkeletonFields>;
  /** Unity: `m_AvatarSkeletonPose`. */
  avatarSkeletonPose: OffsetPtr<SkeletonPoseFields>;
  /** Unity: `m_DefaultPose`. */
  defaultPose: OffsetPtr<SkeletonPoseFields>;
  /** Unity: `m_SkeletonNameIDArray`. */
  skeletonNameIDArray: number[];
  /** Unity: `m_Human`. */
  human: OffsetPtr<HumanFields>;
  /** Unity: `m_HumanSkeletonIndexArray`. */
  humanSkeletonIndexArray: number[];
  /** Unity: `m_HumanSkeletonReverseIndexArray`. */
  humanSkeletonReverseIndexArray: number[];
  /** Unity: `m_RootMotionBoneIndex`. */
  rootMotionBoneIndex: number;
  /** Unity: `m_RootMotionBoneX`. */
  rootMotionBoneX: XForm;
  /** Unity: `m_RootMotionSkeleton`. */
  rootMotionSkeleton: OffsetPtr<SkeletonFields>;
  /** Unity: `m_RootMotionSkeletonPose`. */
  rootMotionSkeletonPose: OffsetPtr<SkeletonPoseFields>;
  /** Unity: `m_RootMotionSkeletonIndexArray`. */
  rootMotionSkeletonIndexArray: number[];
}

/** The friendly form of {@link SkeletonBoneLimit}. */
export interface SkeletonBoneLimitFields {
  /** Unity: `m_Min`. */
  min: Vector3;
  /** Unity: `m_Max`. */
  max: Vector3;
  /** Unity: `m_Value`. */
  value: Vector3;
  /** Unity: `m_Length`. */
  length: number;
  /** Unity: `m_Modified`. Whether the bone has limits of its own rather than Unity's defaults. */
  modified: boolean;
}

/** The friendly form of {@link HumanBone}. */
export interface HumanBoneFields {
  /** Unity: `m_BoneName`. The transform's name. */
  boneName: string;
  /**
   * Unity: `m_HumanName`. The human bone, by Unity's name (`"Hips"`, `"Left Thumb Proximal"`, ...).
   */
  humanName: string;
  /** Unity: `m_Limit`. */
  limit: SkeletonBoneLimitFields;
}

/** The friendly form of {@link SkeletonBone}. */
export interface SkeletonBoneFields {
  /** Unity: `m_Name`. */
  name: string;
  /** Unity: `m_ParentName`. */
  parentName: string;
  /** Unity: `m_Position`. */
  position: Vector3;
  /** Unity: `m_Rotation`. */
  rotation: Quaternion;
  /** Unity: `m_Scale`. */
  scale: Vector3;
}

/** The friendly form of {@link HumanDescription}. */
export interface HumanDescriptionFields {
  /** Unity: `m_Human`. */
  human: HumanBoneFields[];
  /** Unity: `m_Skeleton`. */
  skeleton: SkeletonBoneFields[];
  /** Unity: `m_ArmTwist`. */
  armTwist: number;
  /** Unity: `m_ForeArmTwist`. */
  foreArmTwist: number;
  /** Unity: `m_UpperLegTwist`. */
  upperLegTwist: number;
  /** Unity: `m_LegTwist`. */
  legTwist: number;
  /** Unity: `m_ArmStretch`. */
  armStretch: number;
  /** Unity: `m_LegStretch`. */
  legStretch: number;
  /** Unity: `m_FeetSpacing`. */
  feetSpacing: number;
  /** Unity: `m_GlobalScale`. */
  globalScale: number;
  /** Unity: `m_RootMotionBoneName`. */
  rootMotionBoneName: string;
  /** Unity: `m_HasTranslationDoF`. */
  hasTranslationDoF: boolean;
  /** Unity: `m_HasExtraRoot`. */
  hasExtraRoot: boolean;
  /** Unity: `m_SkeletonHasParents`. */
  skeletonHasParents: boolean;
}

/** The friendly form of {@link Animator}. */
export interface AnimatorFields extends EditorExtensionFields {
  /** Unity: `m_GameObject`. The GameObject it is attached to. */
  gameObject: PPtr;
  /** Unity: `m_Enabled`, a `UInt8`: `true` when it is not 0. */
  enabled: boolean;
  /** Unity: `m_Avatar`. */
  avatar: PPtr;
  /** Unity: `m_Controller`. The `AnimatorController` or `AnimatorOverrideController`. */
  controller: PPtr;
  /** Unity: `m_CullingMode`. 0 always animate, 1 cull update transforms, 2 cull completely. */
  cullingMode: number;
  /** Unity: `m_UpdateMode`. 0 normal, 1 animate physics (`Fixed`), 2 unscaled time. */
  updateMode: number;
  /** Unity: `m_ApplyRootMotion`. */
  applyRootMotion: boolean;
  /** Unity: `m_LinearVelocityBlending`. */
  linearVelocityBlending: boolean;
  /** Unity: `m_StabilizeFeet`. Unity 2020.3.43 to 2020.3, and 2021.2 and later. */
  stabilizeFeet?: boolean;
  /** Unity: `m_AnimatePhysics`. Unity 2023.1 and later. */
  animatePhysics?: boolean;
  /** Unity: `m_HasTransformHierarchy`. */
  hasTransformHierarchy: boolean;
  /** Unity: `m_AllowConstantClipSamplingOptimization`. */
  allowConstantClipSamplingOptimization: boolean;
  /**
   * Unity: `m_KeepAnimatorControllerStateOnDisable`, or its later name
   * `m_KeepAnimatorStateOnDisable` (see {@link Animator}): the one an object has.
   */
  keepAnimatorStateOnDisable: boolean;
  /**
   * Unity: `m_WriteDefaultValuesOnDisable`. Unity 2020.3.46 to 2020.3,
   * 2021.3.20 to 2021.3, and 2022.2.9 and later.
   */
  writeDefaultValuesOnDisable?: boolean;
}

/**
 * An `Animator` as {@link AnimatorFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAnimatorFields(data: Animator): AnimatorFields {
  return {
    ...renamed(data),
    enabled: data.m_Enabled !== 0,
    // The reader sets exactly one of the two names.
    keepAnimatorStateOnDisable: (data.m_KeepAnimatorStateOnDisable ??
      data.m_KeepAnimatorControllerStateOnDisable)!,
  };
}

/** The friendly form of {@link Animation}, a legacy `Animation` component (#314). */
export interface AnimationFields extends EditorExtensionFields {
  /** Unity: `m_GameObject`. The GameObject it is attached to. */
  gameObject: PPtr;
  /** Unity: `m_Enabled`, a `UInt8`: `true` when it is not 0. */
  enabled: boolean;
  /** Unity: `m_Animation`. The default clip. */
  clip: PPtr;
  /** Unity: `m_Animations`. The clips it can play. */
  clips: PPtr[];
  /** Unity: `m_WrapMode`. 0 default, 1 once, 2 loop, 4 ping-pong, 8 clamp forever. */
  wrapMode: number;
  /** Unity: `m_PlayAutomatically`. */
  playAutomatically: boolean;
  /** Unity: `m_AnimatePhysics`. */
  animatePhysics: boolean;
  /** Unity: `m_UpdateMode`. Unity 2023.1 and later. */
  updateMode?: number;
  /** Unity: `m_CullingType`. 0 always animate, 1 based on renderers. */
  cullingType: number;
}

/**
 * An `Animation` as {@link AnimationFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAnimationFields(data: Animation): AnimationFields {
  const { m_Animation: clip, m_Animations: clips, ...rest } = data;
  return { ...renamed(rest), enabled: data.m_Enabled !== 0, clip, clips };
}

/** The friendly form of {@link AnimatorController}. */
export interface AnimatorControllerFields extends NamedObjectFields {
  /** Unity: `m_EvaluateTransitionsOnStart`. Unity 6000.4 and later. */
  evaluateTransitionsOnStart?: boolean;
  /** Unity: `m_ControllerSize`. The byte size of the runtime controller blob. */
  controllerSize: number;
  /** Unity: `m_Controller`. Layers, state machines and parameters. */
  controller: ControllerConstantFields;
  /** Unity: `m_TOS`. Name hash (CRC32) to name, as `[hash, name]` pairs. */
  tos: [number, string][];
  /** Unity: `m_AnimationClips`. */
  animationClips: PPtr[];
  /** Unity: `m_StateMachineBehaviourVectorDescription`. */
  stateMachineBehaviourVectorDescription: StateMachineBehaviourVectorDescriptionFields;
  /** Unity: `m_StateMachineBehaviours`. */
  stateMachineBehaviours: PPtr[];
  /** Unity: `m_MultiThreadedStateMachine`. */
  multiThreadedStateMachine: boolean;
}

/**
 * An `AnimatorController` as {@link AnimatorControllerFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAnimatorControllerFields(data: AnimatorController): AnimatorControllerFields {
  return renamed(data);
}

/** The friendly form of {@link AnimationClipOverride}. */
export interface AnimationClipOverrideFields {
  /** Unity: `m_OriginalClip`. The clip of the base controller. */
  originalClip: PPtr;
  /** Unity: `m_OverrideClip`. The clip played instead; a null pointer when not overridden. */
  overrideClip: PPtr;
}

/** The friendly form of {@link AnimatorOverrideController}. */
export interface AnimatorOverrideControllerFields extends NamedObjectFields {
  /** Unity: `m_Controller`. The controller whose clips it overrides. */
  controller: PPtr;
  /** Unity: `m_Clips`. */
  clips: AnimationClipOverrideFields[];
}

/**
 * An `AnimatorOverrideController` as {@link AnimatorOverrideControllerFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAnimatorOverrideControllerFields(
  data: AnimatorOverrideController,
): AnimatorOverrideControllerFields {
  return renamed(data);
}

/** The friendly form of {@link Avatar}. */
export interface AvatarFields extends NamedObjectFields {
  /** Unity: `m_AvatarSize`. The byte size of the runtime avatar blob. */
  avatarSize: number;
  /** Unity: `m_Avatar`. Skeletons, poses and the humanoid part. */
  avatar: AvatarConstantFields;
  /** Unity: `m_TOS`. Path hash to transform path, as `[hash, path]` pairs. */
  tos: [number, string][];
  /** Unity: `m_HumanDescription`. How the avatar was built. */
  humanDescription: HumanDescriptionFields;
}

/**
 * An `Avatar` as {@link AvatarFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAvatarFields(data: Avatar): AvatarFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// AnimationClip (#302)

/** The friendly form of {@link AnimationCurve}: keys of a value over time. */
export interface AnimationCurveFields<T> {
  /** Unity: `m_Curve`. The keys, Unity's names kept (none has the `m_` prefix). */
  curve: Keyframe<T>[];
  /** Unity: `m_PreInfinity`. Unity's `WrapMode` before the first key. */
  preInfinity: number;
  /** Unity: `m_PostInfinity`. Unity's `WrapMode` after the last key. */
  postInfinity: number;
  /** Unity: `m_RotationOrder`. */
  rotationOrder: number;
}

/** The friendly form of {@link QuaternionCurve}. */
export interface QuaternionCurveFields {
  curve: AnimationCurveFields<Quaternion>;
  path: string;
}

/** The friendly form of {@link Vector3Curve}. */
export interface Vector3CurveFields {
  curve: AnimationCurveFields<Vector3>;
  path: string;
}

/** The friendly form of a compressed curve's values (`PackedQuatVector`). */
export interface PackedQuatVectorFields {
  /** Unity: `m_NumItems`. */
  numItems: number;
  /** Unity: `m_Data`. The packed bits, a view (R7). */
  data: Uint8Array;
}

/** The friendly form of {@link CompressedAnimationCurve}. */
export interface CompressedAnimationCurveFields {
  /** Unity: `m_Path`. */
  path: string;
  /** Unity: `m_Times`. */
  times: PackedIntVectorFields;
  /** Unity: `m_Values`. */
  values: PackedQuatVectorFields;
  /** Unity: `m_Slopes`. */
  slopes: PackedFloatVectorFields;
  /** Unity: `m_PreInfinity`. */
  preInfinity: number;
  /** Unity: `m_PostInfinity`. */
  postInfinity: number;
}

/** The friendly form of {@link FloatCurve}: its other fields keep Unity's names. */
export interface FloatCurveFields extends Omit<FloatCurve, "curve"> {
  curve: AnimationCurveFields<number>;
}

/** The friendly form of {@link DenseClip}. */
export interface DenseClipFields {
  /** Unity: `m_FrameCount`. */
  frameCount: number;
  /** Unity: `m_CurveCount`. */
  curveCount: number;
  /** Unity: `m_SampleRate`. */
  sampleRate: number;
  /** Unity: `m_BeginTime`. */
  beginTime: number;
  /** Unity: `m_SampleArray`. `curveCount` samples per frame, raw. */
  sampleArray: number[];
}

/** The friendly form of {@link Clip}: the three parts of a Mecanim clip's curves. */
export interface ClipFields {
  /** Unity: `m_StreamedClip`. Raw words, not decoded. */
  streamedClip: StreamedClip;
  /** Unity: `m_DenseClip`. */
  denseClip: DenseClipFields;
  /** Unity: `m_ConstantClip`. */
  constantClip: ConstantClip;
}

/** The friendly form of {@link HumanGoal}. */
export interface HumanGoalFields {
  /** Unity: `m_X`. */
  x: XForm;
  /** Unity: `m_WeightT`. */
  weightT: number;
  /** Unity: `m_WeightR`. */
  weightR: number;
  /** Unity: `m_HintT`. */
  hintT: Vector3;
  /** Unity: `m_HintWeightT`. */
  hintWeightT: number;
}

/** The friendly form of {@link HandPose}. */
export interface HandPoseFields {
  /** Unity: `m_GrabX`. */
  grabX: XForm;
  /** Unity: `m_DoFArray`. One float per finger degree of freedom. */
  doFArray: number[];
  /** Unity: `m_Override`. */
  override: number;
  /** Unity: `m_CloseOpen`. */
  closeOpen: number;
  /** Unity: `m_InOut`. */
  inOut: number;
  /** Unity: `m_Grab`. */
  grab: number;
}

/** The friendly form of {@link HumanPose}. */
export interface HumanPoseFields {
  /** Unity: `m_RootX`. */
  rootX: XForm;
  /** Unity: `m_LookAtPosition`. */
  lookAtPosition: Vector3;
  /** Unity: `m_LookAtWeight`. */
  lookAtWeight: Vector4;
  /** Unity: `m_GoalArray`. */
  goalArray: HumanGoalFields[];
  /** Unity: `m_LeftHandPose`. */
  leftHandPose: HandPoseFields;
  /** Unity: `m_RightHandPose`. */
  rightHandPose: HandPoseFields;
  /** Unity: `m_DoFArray`. One float per muscle. */
  doFArray: number[];
  /** Unity: `m_TDoFArray`. */
  tDoFArray: Vector3[];
}

/** The friendly form of {@link ValueDelta}. */
export interface ValueDeltaFields {
  /** Unity: `m_Start`. */
  start: number;
  /** Unity: `m_Stop`. */
  stop: number;
}

/** The friendly form of {@link ClipMuscleConstant}. */
export interface ClipMuscleConstantFields {
  /** Unity: `m_DeltaPose`. */
  deltaPose: HumanPoseFields;
  /** Unity: `m_StartX`. */
  startX: XForm;
  /** Unity: `m_StopX`. */
  stopX: XForm;
  /** Unity: `m_LeftFootStartX`. */
  leftFootStartX: XForm;
  /** Unity: `m_RightFootStartX`. */
  rightFootStartX: XForm;
  /** Unity: `m_AverageSpeed`. */
  averageSpeed: Vector3;
  /** Unity: `m_Clip`. */
  clip: OffsetPtr<ClipFields>;
  /** Unity: `m_StartTime`. */
  startTime: number;
  /** Unity: `m_StopTime`. */
  stopTime: number;
  /** Unity: `m_OrientationOffsetY`. */
  orientationOffsetY: number;
  /** Unity: `m_Level`. */
  level: number;
  /** Unity: `m_CycleOffset`. */
  cycleOffset: number;
  /** Unity: `m_AverageAngularSpeed`. */
  averageAngularSpeed: number;
  /** Unity: `m_IndexArray`. Each binding's curve index, -1 for none. */
  indexArray: number[];
  /** Unity: `m_ValueArrayDelta`. */
  valueArrayDelta: ValueDeltaFields[];
  /** Unity: `m_ValueArrayReferencePose`. */
  valueArrayReferencePose: number[];
  /** Unity: `m_Mirror`. */
  mirror: boolean;
  /** Unity: `m_LoopTime`. */
  loopTime: boolean;
  /** Unity: `m_LoopBlend`. */
  loopBlend: boolean;
  /** Unity: `m_LoopBlendOrientation`. */
  loopBlendOrientation: boolean;
  /** Unity: `m_LoopBlendPositionY`. */
  loopBlendPositionY: boolean;
  /** Unity: `m_LoopBlendPositionXZ`. */
  loopBlendPositionXZ: boolean;
  /** Unity: `m_StartAtOrigin`. */
  startAtOrigin: boolean;
  /** Unity: `m_KeepOriginalOrientation`. */
  keepOriginalOrientation: boolean;
  /** Unity: `m_KeepOriginalPositionY`. */
  keepOriginalPositionY: boolean;
  /** Unity: `m_KeepOriginalPositionXZ`. */
  keepOriginalPositionXZ: boolean;
  /** Unity: `m_HeightFromFeet`. */
  heightFromFeet: boolean;
}

/**
 * The friendly form of {@link AnimationClip}. The structs whose fields have
 * no `m_` prefix (`PPtrCurve`, `AnimationEvent`, the bindings) keep their
 * low-level shape.
 */
export interface AnimationClipFields extends NamedObjectFields {
  /** Unity: `m_Legacy`. A legacy clip keeps its curves in the curve arrays. */
  legacy: boolean;
  /** Unity: `m_Compressed`. */
  compressed: boolean;
  /** Unity: `m_UseHighQualityCurve`. */
  useHighQualityCurve: boolean;
  /** Unity: `m_RotationCurves`. */
  rotationCurves: QuaternionCurveFields[];
  /** Unity: `m_CompressedRotationCurves`. */
  compressedRotationCurves: CompressedAnimationCurveFields[];
  /** Unity: `m_EulerCurves`. */
  eulerCurves: Vector3CurveFields[];
  /** Unity: `m_PositionCurves`. */
  positionCurves: Vector3CurveFields[];
  /** Unity: `m_ScaleCurves`. */
  scaleCurves: Vector3CurveFields[];
  /** Unity: `m_FloatCurves`. */
  floatCurves: FloatCurveFields[];
  /** Unity: `m_PPtrCurves`. */
  pptrCurves: PPtrCurve[];
  /** Unity: `m_SampleRate`. */
  sampleRate: number;
  /** Unity: `m_WrapMode`. */
  wrapMode: number;
  /** Unity: `m_Bounds`. */
  bounds: AABBFields;
  /** Unity: `m_MuscleClipSize`. The byte size of the runtime clip blob; 0 for a legacy clip. */
  muscleClipSize: number;
  /** Unity: `m_MuscleClip`. A Mecanim clip's curves, raw, and its settings. */
  muscleClip: ClipMuscleConstantFields;
  /** Unity: `m_ClipBindingConstant`. */
  clipBindingConstant: AnimationClipBindingConstant;
  /** Unity: `m_HasGenericRootTransform`. */
  hasGenericRootTransform: boolean;
  /** Unity: `m_HasMotionFloatCurves`. */
  hasMotionFloatCurves: boolean;
  /** Unity: `m_Events`. */
  events: AnimationEvent[];
}

/**
 * An `AnimationClip` as {@link AnimationClipFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toAnimationClipFields(data: AnimationClip): AnimationClipFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// GameObject, Transform, MeshFilter, MeshRenderer, SkinnedMeshRenderer (#305)

/** The friendly form of {@link GameObject}. */
export interface GameObjectFields extends EditorExtensionFields {
  /**
   * Unity: `m_Component`. Its components, each a `ComponentPair` whose one
   * field is `component`: a `Transform` first, then the rest in the
   * inspector's order.
   */
  component: ComponentPair[];
  /** Unity: `m_Layer`. 0 to 31. */
  layer: number;
  /** Unity: `m_Name`. */
  name: string;
  /** Unity: `m_Tag`. An index into the project's tags, 0 `Untagged`. */
  tag: number;
  /** Unity: `m_IsActive`. The GameObject's own active flag (`activeSelf`). */
  isActive: boolean;
}

/**
 * A `GameObject` as {@link GameObjectFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toGameObjectFields(data: GameObject): GameObjectFields {
  return renamed(data);
}

/** The friendly form of {@link Transform}. */
export interface TransformFields extends EditorExtensionFields {
  /** Unity: `m_GameObject`. The GameObject it is attached to. */
  gameObject: PPtr;
  /** Unity: `m_LocalRotation`. Rotation relative to the parent. */
  localRotation: Quaternion;
  /** Unity: `m_LocalPosition`. Position relative to the parent. */
  localPosition: Vector3;
  /** Unity: `m_LocalScale`. Scale relative to the parent. */
  localScale: Vector3;
  /** Unity: `m_Children`. The child Transforms, in hierarchy order. */
  children: PPtr[];
  /** Unity: `m_Father`. The parent Transform; a null pointer for a root. */
  father: PPtr;
}

/**
 * A `Transform` as {@link TransformFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toTransformFields(data: Transform): TransformFields {
  return renamed(data);
}

/** The friendly form of {@link RectTransform}: the {@link TransformFields} and the anchors. */
export interface RectTransformFields extends TransformFields {
  /**
   * Unity: `m_AnchorMin`. The anchor of the lower left corner, as a fraction of the
   * parent's rectangle.
   */
  anchorMin: Vector2;
  /**
   * Unity: `m_AnchorMax`. The anchor of the upper right corner, as a fraction of the
   * parent's rectangle.
   */
  anchorMax: Vector2;
  /**
   * Unity: `m_AnchoredPosition`. The pivot's position relative to the anchors' reference point.
   */
  anchoredPosition: Vector2;
  /**
   * Unity: `m_SizeDelta`. The size relative to the distances between the anchors.
   */
  sizeDelta: Vector2;
  /**
   * Unity: `m_Pivot`. The point it rotates and scales around, as a fraction of its own rectangle.
   */
  pivot: Vector2;
}

/**
 * A `RectTransform` as {@link RectTransformFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toRectTransformFields(data: RectTransform): RectTransformFields {
  return renamed(data);
}

/** The friendly form of {@link MeshFilter}. */
export interface MeshFilterFields extends EditorExtensionFields {
  /** Unity: `m_GameObject`. The GameObject it is attached to. */
  gameObject: PPtr;
  /** Unity: `m_Mesh`. */
  mesh: PPtr;
}

/**
 * A `MeshFilter` as {@link MeshFilterFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toMeshFilterFields(data: MeshFilter): MeshFilterFields {
  return renamed(data);
}

/** The friendly form of {@link Renderer}: the fields every renderer starts with. */
export interface RendererFields extends EditorExtensionFields {
  /** Unity: `m_GameObject`. The GameObject it is attached to. */
  gameObject: PPtr;
  /** Unity: `m_Enabled`. */
  enabled: boolean;
  /** Unity: `m_CastShadows`. `ShadowCastingMode`: 0 off, 1 on, 2 two sided, 3 shadows only. */
  castShadows: number;
  /** Unity: `m_ReceiveShadows`. */
  receiveShadows: number;
  /** Unity: `m_DynamicOccludee`. */
  dynamicOccludee: number;
  /** Unity: `m_StaticShadowCaster`. Unity 2021.1 and later. */
  staticShadowCaster?: number;
  /** Unity: `m_MotionVectors`. `MotionVectorGenerationMode`. */
  motionVectors: number;
  /** Unity: `m_LightProbeUsage`. */
  lightProbeUsage: number;
  /** Unity: `m_ReflectionProbeUsage`. */
  reflectionProbeUsage: number;
  /** Unity: `m_RayTracingMode`. Unity 2019.3 and later. */
  rayTracingMode?: number;
  /** Unity: `m_RayTraceProcedural`. Unity 2020.1 and later. */
  rayTraceProcedural?: number;
  /** Unity: `m_RayTracingAccelStructBuildFlagsOverride`. Unity 2023.2 and later. */
  rayTracingAccelStructBuildFlagsOverride?: number;
  /** Unity: `m_RayTracingAccelStructBuildFlags`. Unity 2023.2 and later. */
  rayTracingAccelStructBuildFlags?: number;
  /** Unity: `m_SmallMeshCulling`. Unity 2023.3 (6000.0) and later. */
  smallMeshCulling?: number;
  /** Unity: `m_ForceMeshLod`. Unity 6000.2 and later. */
  forceMeshLod?: number;
  /** Unity: `m_MeshLodSelectionBias`. Unity 6000.2 and later. */
  meshLodSelectionBias?: number;
  /** Unity: `m_RenderingLayerMask`. */
  renderingLayerMask: number;
  /** Unity: `m_RendererPriority`. */
  rendererPriority: number;
  /** Unity: `m_LightmapIndex`. 65535 when the renderer has no lightmap. */
  lightmapIndex: number;
  /** Unity: `m_LightmapIndexDynamic`. */
  lightmapIndexDynamic: number;
  /** Unity: `m_LightmapTilingOffset`. */
  lightmapTilingOffset: Vector4;
  /** Unity: `m_LightmapTilingOffsetDynamic`. */
  lightmapTilingOffsetDynamic: Vector4;
  /** Unity: `m_Materials`. */
  materials: PPtr[];
  /** Unity: `m_StaticBatchInfo`. */
  staticBatchInfo: StaticBatchInfo;
  /** Unity: `m_StaticBatchRoot`. */
  staticBatchRoot: PPtr;
  /** Unity: `m_ProbeAnchor`. */
  probeAnchor: PPtr;
  /** Unity: `m_LightProbeVolumeOverride`. */
  lightProbeVolumeOverride: PPtr;
  /** Unity: `m_SortingLayerID`. */
  sortingLayerID: number;
  /** Unity: `m_SortingLayer`. */
  sortingLayer: number;
  /** Unity: `m_SortingOrder`. */
  sortingOrder: number;
  /** Unity: `m_MaskInteraction`. `SpriteMaskInteraction`. Unity 6000.3 and later. */
  maskInteraction?: number;
}

/** The friendly form of {@link MeshRenderer}. */
export interface MeshRendererFields extends RendererFields {
  /** Unity: `m_AdditionalVertexStreams`. */
  additionalVertexStreams: PPtr;
  /** Unity: `m_EnlightenVertexStream`. Unity 2020.1 and later. */
  enlightenVertexStream?: PPtr;
}

/**
 * A `MeshRenderer` as {@link MeshRendererFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toMeshRendererFields(data: MeshRenderer): MeshRendererFields {
  return renamed(data);
}

/** The friendly form of {@link SkinnedMeshRenderer}. */
export interface SkinnedMeshRendererFields extends RendererFields {
  /** Unity: `m_Quality`. `SkinQuality`: 0 auto, 1, 2 or 4 bones. */
  quality: number;
  /** Unity: `m_UpdateWhenOffscreen`. */
  updateWhenOffscreen: boolean;
  /** Unity: `m_SkinnedMotionVectors`. */
  skinnedMotionVectors: boolean;
  /** Unity: `m_Mesh`. The skinned `Mesh`. */
  mesh: PPtr;
  /** Unity: `m_Bones`. The bone Transforms, in the order of the mesh's bind poses. */
  bones: PPtr[];
  /** Unity: `m_BlendShapeWeights`. One weight per blend shape of the mesh, 0 to 100. */
  blendShapeWeights: number[];
  /** Unity: `m_RootBone`. */
  rootBone: PPtr;
  /** Unity: `m_AABB` (the rule would make it `aABB`). The bounds, relative to the root bone. */
  aabb: AABBFields;
  /** Unity: `m_DirtyAABB`. */
  dirtyAABB: boolean;
}

/**
 * A `SkinnedMeshRenderer` as {@link SkinnedMeshRendererFields}.
 *
 * @param data what `obj.read()` returns for the object
 */
export function toSkinnedMeshRendererFields(data: SkinnedMeshRenderer): SkinnedMeshRendererFields {
  return renamed(data);
}

// ---------------------------------------------------------------------------
// Helpers

/**
 * The names {@link friendlyKey}'s rule gets wrong, by Unity name; `null` drops
 * the field. A name that means different things in different classes is left to
 * their mappers.
 */
const RENAMES = {
  m_TextureFormat: "format",
  m_3D: "is3D",
  m_RD: "renderData",
  // VertexData's, which holds the bytes.
  m_DataSize: "data",
  "*spriteInstanceData": "spriteInstanceData",
  // Unity's typo.
  m_PixelAspecRatioNum: "pixelAspectRatioNum",
  m_PixelAspecRatioDen: "pixelAspectRatioDen",
  // The reader's `imageData` and `audioData` are these whenever they hold anything.
  "image data": null,
  m_AudioData: null,
  // An `Animator`'s older name for `m_KeepAnimatorStateOnDisable`.
  m_KeepAnimatorControllerStateOnDisable: "keepAnimatorStateOnDisable",
  "(int&)m_LayerBlendingMode": "layerBlendingMode",
  // Names that start with an abbreviation: the rule would give `uV`, `lOD`, ...
  m_UV: "uv",
  m_UVInfo: "uvInfo",
  m_LOD: "lod",
  m_UAVParams: "uavParams",
  m_ID: "id",
  m_TOS: "tos",
  m_IKPass: "ikPass",
  m_IKOnFeet: "ikOnFeet",
  m_PPtrCurves: "pptrCurves",
  m_AABB: "aabb",
} as const satisfies Record<string, string | null>;

/** What {@link friendlyKey} returns for the key `K`, `never` for a dropped one. */
type FriendlyKey<K> = K extends keyof typeof RENAMES
  ? Exclude<(typeof RENAMES)[K], null>
  : K extends `m_${infer Name}`
    ? Uncapitalize<Name>
    : K extends string
      ? Uncapitalize<K>
      : never;

/** Fields that are the file's `number` in a reader's result and a {@link TextureFormat} here. */
type FormatKey = "m_TextureFormat" | "m_ForcedFallbackFormat";

/**
 * What {@link renamed} returns for a `T`. It is why the mappers need no casts:
 * the compiler checks each reader's result, renamed, against its `Fields` type.
 */
type Friendly<T> = T extends string | number | bigint | boolean | undefined | ArrayBufferView | PPtr
  ? T
  : T extends readonly unknown[]
    ? { [I in keyof T]: Friendly<T[I]> }
    : {
        [K in keyof T as FriendlyKey<K>]: K extends FormatKey ? TextureFormat : Friendly<T[K]>;
      };

/** {@link friendlyKey}'s results so far. */
const friendlyKeys = new Map<string, string | null>(Object.entries(RENAMES));

/** The rule: without `m_`, first letter in lower case, unless {@link RENAMES} says otherwise. */
function friendlyKey(key: string): string | null {
  let name = friendlyKeys.get(key);
  if (name === undefined) {
    const bare = key.startsWith("m_") ? key.slice(2) : key;
    name = bare.charAt(0).toLowerCase() + bare.slice(1);
    friendlyKeys.set(key, name);
  }
  return name;
}

/**
 * A reader's result with the keys of every object in it renamed by
 * {@link friendlyKey}, except inside a {@link PPtr}, which keeps Unity's. A
 * field a version does not have (`undefined`) is absent. Whatever has nothing
 * to rename is passed on as it is, not copied: bytes (R7), numbers, vectors.
 */
function renamed<T>(value: T): Friendly<T> {
  return rename(value) as Friendly<T>;
}

function rename(value: unknown): unknown {
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) {
    let out = value;
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i];
      if (typeof item !== "object") continue;
      const friendly = rename(item);
      if (friendly === item) continue;
      if (out === value) out = [...value];
      out[i] = friendly;
    }
    return out;
  }
  if ("m_FileID" in value) return value;
  const fields = value as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  for (const key in fields) {
    const field = fields[key];
    const name = friendlyKey(key);
    const friendly = typeof field === "object" ? rename(field) : field;
    if (!out) {
      if (name === key && Object.is(friendly, field) && field !== undefined) continue;
      // The first change: copy the fields before it, which had none.
      out = {};
      for (const before in fields) {
        if (before === key) break;
        out[before] = fields[before];
      }
    }
    if (name !== null && friendly !== undefined) out[name] = friendly;
  }
  return out ?? value;
}
