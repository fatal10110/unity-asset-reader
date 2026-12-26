#!/usr/bin/env python3
"""Record what Unity plays between a Mecanim clip's keys as goldens (#379).

For the values of a Mecanim clip between its keys only, the oracle is the Unity
editor (plan section 5, revision 2026-12-26a): AssetStudio's exports keep the
keys, not the curve between them. In each editor this script opens a scratch
project outside the repository, loads the COMMITTED typed bundles with
`AssetBundle.LoadFromFile`, and samples each clip of CLIPS with
`AnimationClip.SampleAnimation` on a fresh GameObject hierarchy at and between
its keys. It records the values of the channels the clip drives in
`fixtures/clip-sample-unity-goldens.json`. Nothing here runs this library (R12).

A clip loaded from a bundle has no editor curves, so what is sampled is the
streamed, dense and constant data of its `m_MuscleClip`, as in a player.

The editor code is C#, which the repository must not hold as a file (R2): it
lives in ORACLE_CS below and is written into each scratch project.

  python3 scripts/make-clip-sample-goldens.py \\
      --work <scratch dir on the Windows host> \\
      --settings '<project with ProjectSettings/ and Packages/, {version} in it>' \\
      --unity 6000.3.26f1=<Unity.exe>
"""

import argparse
import hashlib
import json
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUNDLES = ROOT / "fixtures" / "bundles"
GOLDEN = ROOT / "fixtures" / "clip-sample-unity-goldens.json"
EDITORS = ("6000.3.26f1",)
# Where in a segment the clips are sampled: 0 is the key itself.
FRACTIONS = (0, 0.1, 0.25, 0.5, 0.75, 0.9)
ANIMATION = "editor/{version}/animation/lz4/animation"
LEGACY = "editor/{version}/legacy-animation/lz4/legacy-animation"
SAMPLES = "editor/{version}/clip-samples/lz4/clip-samples"
SCENE = "editor/{version}/scene/lz4/scene"
RIG = (SAMPLES, "rig")
# Clip -> its committed typed bundle, the prefab to sample it on with that one's bundle (None:
# the section 23 hierarchy, made in code), the seconds of a segment, the segments sampled, and
# the channels recorded as <path>:<channel>.
CLIPS = {
    "dense": (ANIMATION, None, 1 / 30, (0, 1, 7, 28, 29), ("Body:translation",)),
    "dense60": (ANIMATION, None, 1 / 60, (0, 1, 7, 118, 119), ("Body/Arm:scale", "Body:amount")),
    "mixed": (ANIMATION, None, 1 / 30, (0, 1, 7, 28, 29),
              ("Body:translation", "Body/Arm:scale", "Body:amount")),
    "mecanim": (ANIMATION, None, 0.25, (0, 1, 2, 3),
                ("Body:translation", "Body/Arm:rotation", "Body:scale", "Body:amount",
                 "Body/Arm/Tip:alpha")),
    "walk": (LEGACY, (LEGACY, "legacy"), 0.25, (0, 1, 2, 3),
             ("Body:translation", "Body/Arm:rotation", "Skin:weights")),
    "smooth": (SAMPLES, RIG, 0.25, (0, 1, 2, 3), ("Skin:weights",)),
    "muscles": (SAMPLES, (SCENE, "humanoid"), 0.1, range(10),
                ("Hips/Spine:rotation",
                 "Hips/Spine/Chest/LeftShoulder/LeftUpperArm:rotation")),
    "frames": (SAMPLES, RIG, 0.1, (0, 1, 4, 8, 9), ("Body/Arm:rotation", "Skin:weights")),
    # Keyed from 0.5 s to 1.5 s and from -0.5 s to 0.5 s (#412).
    "late": (SAMPLES, RIG, 0.1, (0, 4, 5, 6, 9, 14), ("Body:translation", "Body/Arm:scale")),
    "early": (SAMPLES, RIG, 0.1, (-5, -4, -1, 0, 1, 4), ("Body:translation", "Body/Arm:scale")),
}

PROPS_CS = """using UnityEngine;

// fixtures/BUILDING.md section 23: the script the `amount` curves name.
public class FixtureProps : MonoBehaviour
{
    public float amount;
}
"""

ORACLE_CS = r"""
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using UnityEngine;

// The clip sampling oracle (#379), written into a scratch project by
// scripts/make-clip-sample-goldens.py. The request file has a line per clip:
// name | bundle | prefab's bundle | prefab or empty | times | channels.
public static class ClipSampleOracle
{
    static string F(float f) { return ((double)f).ToString("G17", CultureInfo.InvariantCulture); }

    static string Arg(string name)
    {
        var args = Environment.GetCommandLineArgs();
        return args[Array.IndexOf(args, name) + 1];
    }

    // The hierarchy the section 23 clips are bound to.
    static GameObject Rig()
    {
        var rig = new GameObject("rig");
        var at = rig.transform;
        foreach (var name in new[] { "Body", "Arm", "Tip" })
        {
            var t = new GameObject(name).transform;
            t.SetParent(at, false);
            at = t;
        }
        rig.transform.Find("Body").gameObject.AddComponent<FixtureProps>();
        at.gameObject.AddComponent<SpriteRenderer>();
        return rig;
    }

    static IEnumerable<float> Read(GameObject root, string channel)
    {
        var parts = channel.Split(':');
        var t = parts[0] == "" ? root.transform : root.transform.Find(parts[0]);
        switch (parts[1])
        {
            case "translation": return new[] { t.localPosition.x, t.localPosition.y, t.localPosition.z };
            case "rotation": return new[] { t.localRotation.x, t.localRotation.y, t.localRotation.z, t.localRotation.w };
            case "scale": return new[] { t.localScale.x, t.localScale.y, t.localScale.z };
            case "amount": return new[] { t.GetComponent<FixtureProps>().amount };
            case "alpha": return new[] { t.GetComponent<SpriteRenderer>().color.a };
            case "weights":
                var smr = t.GetComponent<SkinnedMeshRenderer>();
                return Enumerable.Range(0, smr.sharedMesh.blendShapeCount).Select(i => smr.GetBlendShapeWeight(i)).ToArray();
        }
        throw new Exception("unknown channel " + channel);
    }

    static string Sample(AssetBundle bundle, AssetBundle prefabs, string name, string prefab, float[] times, string[] channels)
    {
        var clip = bundle.LoadAsset<AnimationClip>(name);
        if (clip == null || clip.legacy) throw new Exception("no Mecanim clip " + name);
        var samples = new List<string>();
        foreach (var time in times)
        {
            // A new hierarchy each time, so that no sample shows the one before.
            var root = prefab == "" ? Rig() : UnityEngine.Object.Instantiate(prefabs.LoadAsset<GameObject>(prefab));
            if (root.GetComponent<Animator>() == null) root.AddComponent<Animator>();
            clip.SampleAnimation(root, time);
            samples.Add("{\"time\":" + F(time) + ",\"values\":{" + string.Join(",", channels.Select(c =>
                "\"" + c + "\":[" + string.Join(",", Read(root, c).Select(F).ToArray()) + "]").ToArray()) + "}}");
            UnityEngine.Object.DestroyImmediate(root);
        }
        return "\"" + name + "\":{\"samples\":[" + string.Join(",", samples.ToArray()) + "]}";
    }

    public static void Run()
    {
        var clips = new List<string>();
        foreach (var line in File.ReadAllLines(Arg("-uarRequest")))
        {
            var f = line.Split('|');
            var bundle = AssetBundle.LoadFromFile(Path.GetFullPath(f[1]));
            if (bundle == null) throw new Exception("cannot load " + f[1]);
            var prefabs = f[2] == f[1] ? bundle : AssetBundle.LoadFromFile(Path.GetFullPath(f[2]));
            if (prefabs == null) throw new Exception("cannot load " + f[2]);
            var times = f[4].Split(',').Select(t => (float)double.Parse(t, CultureInfo.InvariantCulture)).ToArray();
            clips.Add(Sample(bundle, prefabs, f[0], f[3], times, f[5].Split(',')));
            if (prefabs != bundle) prefabs.Unload(true);
            bundle.Unload(true);
        }
        File.WriteAllText(Arg("-uarOut"), "{\"unity\":\"" + Application.unityVersion + "\",\"clips\":{" + string.Join(",", clips.ToArray()) + "}}");
        Debug.Log("ORACLE-OK clip samples " + Application.unityVersion);
    }
}
"""


def win(path):
    """The Windows form of a WSL path, for Unity's command line."""
    return subprocess.run(["wslpath", "-w", str(path)], check=True, capture_output=True,
                          text=True).stdout.strip()


def run_editor(version, exe, work, settings):
    """Run the oracle in one editor; return its clips, each with the bundle it is from."""
    project = work / f"uar-379-oracle-{version}"
    template = pathlib.Path(settings.format(version=version))
    for sub in ("ProjectSettings", "Packages"):
        if not (project / sub).exists():
            shutil.copytree(template / sub, project / sub)
    for path, text in (("Assets/Editor/ClipSampleOracle.cs", ORACLE_CS.lstrip()),
                       ("Assets/Scripts/FixtureProps.cs", PROPS_CS)):
        (project / path).parent.mkdir(parents=True, exist_ok=True)
        (project / path).write_text(text, newline="\n")
    (project / "bundles").mkdir(exist_ok=True)
    out = project / "oracle.json"
    out.unlink(missing_ok=True)
    lines, clips = [], {}
    for clip, (bundle, prefab, seconds, segments, channels) in CLIPS.items():
        source, name = prefab or (bundle, "")
        clips[clip] = {}
        local = []
        for key, template in (("bundle", bundle), ("prefab", source)):
            rel = template.format(version=version)
            # A copy on the Windows side: the editor reads it from a local disk.
            local.append("bundles/" + rel.replace("/", "-"))
            shutil.copyfile(BUNDLES / rel, project / local[-1])
            if key == "bundle" or source != bundle:
                sha = hashlib.sha256((BUNDLES / rel).read_bytes()).hexdigest()
                clips[clip][key] = {"file": rel, "sha256": sha}
        times = [(k + f) * seconds for k in segments for f in FRACTIONS]
        lines.append("|".join((clip, *local, name, ",".join(map(repr, times)),
                               ",".join(channels))))
    request = project / "request.txt"
    request.write_text("\n".join(lines) + "\n")
    code = subprocess.run([exe, "-batchmode", "-nographics", "-quit", "-projectPath", win(project),
                           "-executeMethod", "ClipSampleOracle.Run", "-logFile",
                           win(project / "oracle.log"), "-uarRequest", win(request),
                           "-uarOut", win(project) + "\\oracle.json"]).returncode
    if code != 0 or not out.exists():
        raise SystemExit(f"{version}: Unity exited {code}; see {project / 'oracle.log'}")
    data = json.loads(out.read_text(encoding="utf-8-sig"))
    if data["unity"] != version:
        raise SystemExit(f"{exe} is Unity {data['unity']}, not {version}")
    return {clip: {**clips[clip], **data["clips"][clip]} for clip in CLIPS}


def dump(golden):
    """The golden as JSON with one sample per line, so the file stays readable and small."""
    samples = []

    def mark(sample):
        samples.append(json.dumps(sample))
        return f"@{len(samples) - 1}@"

    marked = {**golden, "editors": {v: {"clips": {
        name: {**clip, "samples": [mark(s) for s in clip["samples"]]}
        for name, clip in e["clips"].items()}} for v, e in golden["editors"].items()}}
    text = json.dumps(marked, indent=1)
    for i, line in enumerate(samples):
        text = text.replace(f'"@{i}@"', line, 1)
    return text + "\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--work", required=True, type=pathlib.Path,
                    help="scratch directory on the Windows host for the oracle projects")
    ap.add_argument("--settings", required=True,
                    help="a project whose ProjectSettings/ and Packages/ are copied; {version}")
    ap.add_argument("--unity", action="append", default=[], metavar="VERSION=EXE",
                    help="one per editor")
    a = ap.parse_args()
    exes = dict(u.split("=", 1) for u in a.unity)
    if sorted(exes) != sorted(EDITORS):
        raise SystemExit(f"--unity wants exactly {', '.join(EDITORS)}")
    golden = {
        "_oracle": "Unity editor, AnimationClip.SampleAnimation in batchmode (plan section 5)",
        "_generator": "scripts/make-clip-sample-goldens.py",
        "_units": ("times in seconds of the clip; values as Unity's Transform, "
                   "SkinnedMeshRenderer (weights, usually 0 to 100), FixtureProps and "
                   "SpriteRenderer hold them, each a float32, in Unity's space"),
        "editors": {v: {"clips": run_editor(v, exes[v], a.work, a.settings)} for v in EDITORS},
    }
    GOLDEN.write_text(dump(golden))
    print(f"wrote {GOLDEN.relative_to(ROOT)}")


if __name__ == "__main__":
    sys.exit(main())
