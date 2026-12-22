// What `fields.test.ts` cannot see, as it compares by value (#394): the
// `to*Fields` functions pass bytes and number lists on as they are, never
// copied (R7), leave their input alone, and drop fields that are `undefined`.

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadFixture } from "../../../fixtures/helpers.js";
import type { AnimationClip } from "../src/classes/AnimationClip.js";
import type { AudioClipData } from "../src/classes/AudioClip.js";
import { toAnimationClipFields, toAudioClipFields, toMeshFields } from "../src/classes/fields.js";
import type { MeshData } from "../src/classes/Mesh.js";
import { load } from "../src/env.js";

test("bytes and number lists are passed on, not copied, and the input keeps its names", () => {
  const meshes = [...load(loadFixture("editor/6000.3.26f1/mesh/lz4/mesh-skinned")).assets("Mesh")];
  assert.ok(meshes.length > 0);
  for (const { reader } of meshes) {
    const low = reader.read() as MeshData;
    const keys = Object.keys(low);
    const fields = toMeshFields(low);
    assert.equal(fields.indexBuffer, low.m_IndexBuffer);
    assert.equal(fields.vertexData.data, low.m_VertexData.m_DataSize);
    assert.equal(fields.compressedMesh.vertices.data, low.m_CompressedMesh.m_Vertices.m_Data);
    assert.equal(fields.boneNameHashes, low.m_BoneNameHashes);
    assert.equal(fields.vertices, low.vertices);
    assert.equal(fields.indices, low.indices);
    assert.ok(low.skin);
    assert.equal(fields.skin, low.skin);
    assert.deepStrictEqual(Object.keys(low), keys);
  }

  const animation = load(loadFixture("editor/6000.3.26f1/animation/lz4/animation"));
  const clips = [...animation.assets("AnimationClip")];
  assert.ok(clips.length > 0);
  for (const { reader } of clips) {
    const low = reader.read() as AnimationClip;
    const { clip } = toAnimationClipFields(low).muscleClip;
    const { m_DenseClip, m_StreamedClip } = low.m_MuscleClip.m_Clip.data;
    assert.equal(clip.data.denseClip.sampleArray, m_DenseClip.m_SampleArray);
    assert.equal(clip.data.streamedClip, m_StreamedClip);
  }
});

test("a field that is undefined is absent, at every level", () => {
  const low: AudioClipData = {
    m_Name: "beep",
    m_Size: undefined,
    m_Resource: { m_Source: "", m_Offset: 0, m_Size: undefined as never },
    audioData: new Uint8Array(0),
  };
  const fields = toAudioClipFields(low);
  assert.deepStrictEqual(Object.keys(fields), ["name", "resource", "audioData"]);
  assert.deepStrictEqual(Object.keys(fields.resource!), ["source", "offset"]);
});
