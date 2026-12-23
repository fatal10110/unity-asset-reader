"""Tests for the lane tools: look.py, heavy, the stop signal they carry from a lanewright run, and
lane-setup.sh with decoder-wasm.sh. The lanewright CLI and npm are replaced by fakes.

  python3 -m unittest discover -s scripts/agent-tools -p 'test_*.py'
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOOK = HERE / "look.py"
HEAVY = HERE / "heavy"
SETUP = HERE / "lane-setup.sh"
WASM = HERE / "decoder-wasm.sh"

# Stands in for `lw --state <state> stopcheck <path>...`: prints the banner and exits 3 when a path
# lies in the lane worktree wf-a, and records that it ran.
FAKE_LW = """
import { appendFileSync } from "node:fs";
const [flag, state, cmd, ...paths] = process.argv.slice(2);
appendFileSync(state + "/calls", cmd + "\\n");
if (flag !== "--state" || cmd !== "stopcheck") process.exit(1);
if (paths.some((p) => p.includes("/wf-a"))) {
  console.log("### STOP: run r is stopping.");
  process.exit(3);
}
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp()))
        self.worktrees = self.tmp / "worktrees"
        self.state = self.worktrees / ".lanewright"
        self.state.mkdir(parents=True)
        self.env = dict(os.environ, UAR_WORKTREES=str(self.worktrees))

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def run_py(self, script, *args, check=True, cwd=None):
        r = subprocess.run([sys.executable, str(script), *map(str, args)], capture_output=True, text=True,
                           env=self.env, cwd=cwd)
        if check and r.returncode:
            self.fail(f"{script.name} {args}: rc={r.returncode} {r.stderr}")
        return r

    def stopping_run(self):
        """A run with a STOP file, and its lane worktree wf-a."""
        cli = self.tmp / "lw.mjs"
        cli.write_text(FAKE_LW)
        (self.state / "profile.json").write_text(json.dumps({"cli": str(cli)}))
        (self.state / "r").mkdir()
        (self.state / "r" / "STOP").write_text("")
        wt = self.worktrees / "wf-a"
        wt.mkdir()
        (wt / "f.txt").write_text("line\n")
        return wt


class LookTool(Base):
    def test_batches_ranges_ts_cs_py_and_rg(self):
        src = self.tmp / "src"
        src.mkdir()
        (src / "a.ts").write_text("// file header\n\n/** A thing. */\nexport class T {\n  n = 1;\n  /** Returns n. */\n  get(): number {\n    return this.n;\n  }\n}\n\nexport function free(): void {}\n")
        # C# lives outside the repo (R2); the test writes it only to a temporary directory.
        (src / "A.cs").write_text("class A {\n  /// <summary>Says hi.</summary>\n  public int Hi(int x) {\n    if (x > 0) { return 1; }\n    return 0;\n  }\n  void Other() {}\n}\n")
        (src / "a.py").write_text("class C:\n    @property\n    def hi(self):\n        if self:\n\n            return 1\n        return 0\n\n    def other(self):\n        pass\n")
        out = self.run_py(LOOK, "--root", src, "a.ts:4-5", "ts:.:T.get,free", "cs:A.cs:Hi", "py:a.py:hi", "rg:.:free", "rgl:.:return").stdout
        self.assertIn("4\texport class T {", out)
        self.assertIn("6\t  /** Returns n. */", out)
        self.assertIn("12\texport function free(): void {}", out)
        self.assertNotIn("1\t// file header", out)
        self.assertIn("2\t  /// <summary>Says hi.</summary>", out)
        self.assertIn("6\t  }", out)
        self.assertNotIn("void Other", out)
        self.assertIn("2\t    @property", out)
        self.assertIn("7\t        return 0", out)
        self.assertNotIn("def other", out)
        self.assertRegex(out, r"a\.ts:12:export function free")
        self.assertRegex(out, r"A\.cs:2")
        self.assertNotIn("### STOP", out)

    def test_caps_long_output(self):
        f = self.tmp / "big.txt"
        f.write_text("\n".join(f"line {i}" for i in range(1, 400)))
        out = self.run_py(LOOK, f"{f}:1-399", "--max", "20").stdout
        self.assertIn("20\tline 20", out)
        self.assertNotIn("21\tline 21", out)
        self.assertIn("more lines cut", out)


class StopSignal(Base):
    def test_look_prints_the_banner_for_a_stopping_lane_only(self):
        wt = self.stopping_run()
        self.assertIn("### STOP", self.run_py(LOOK, "--root", wt, "f.txt:1-1").stdout)
        (self.tmp / "f.txt").write_text("line\n")
        self.assertNotIn("### STOP", self.run_py(LOOK, "--root", self.tmp, "f.txt:1-1").stdout)

    def test_lanewright_is_not_asked_while_no_run_is_stopping(self):
        wt = self.stopping_run()
        (self.state / "r" / "STOP").unlink()
        self.assertNotIn("### STOP", self.run_py(LOOK, "--root", wt, "f.txt:1-1").stdout)
        self.assertFalse((self.state / "calls").exists())

    def test_a_missing_lanewright_is_reported_and_does_not_block(self):
        wt = self.stopping_run()
        (self.tmp / "lw.mjs").unlink()
        r = self.run_py(LOOK, "--root", wt, "f.txt:1-1")
        self.assertIn("line", r.stdout)
        self.assertIn("stopcheck failed", r.stderr)
        (self.state / "profile.json").unlink()
        self.assertIn("cannot ask lanewright", self.run_py(LOOK, "--root", wt, "f.txt:1-1").stderr)


class HeavyTool(Base):
    def test_runs_the_command_and_keeps_its_exit_code(self):
        r = self.run_py(HEAVY, sys.executable, "-c", "print('ran'); raise SystemExit(4)", check=False)
        self.assertEqual((r.returncode, r.stdout.strip()), (4, "ran"))
        self.assertTrue((self.worktrees / ".locks" / "cpu.lock").exists())

    def test_lock_is_exclusive(self):
        hold = subprocess.Popen([sys.executable, str(HEAVY), "--lock", "unity", sys.executable, "-c", "import time; time.sleep(1)"],
                                env=self.env, stdout=subprocess.DEVNULL)
        time.sleep(0.3)
        r = self.run_py(HEAVY, "--lock", "unity", sys.executable, "-c", "print('second')")
        hold.wait()
        self.assertIn("waiting for the unity lock", r.stdout)
        self.assertIn("second", r.stdout)

    def test_refuses_in_a_stopping_lane(self):
        r = self.run_py(HEAVY, "true", check=False, cwd=self.stopping_run())
        self.assertEqual(r.returncode, 3)
        self.assertIn("### STOP", r.stdout)


class LaneSetup(Base):
    def setUp(self):
        super().setUp()
        git = self.git
        self.primary = self.tmp / "checkout"
        git("init", "-q", "-b", "main", self.primary)
        for name in ("texture2ddecoder/src/bcn.cpp", "wasm_bindings.cpp", "scripts/build-wasm.sh", "scripts/patch-glue.mjs"):
            self.write_source(name, "old")
        self.write_source(".gitignore", "wasm/\n")
        self.commit()
        self.wt = self.primary / ".claude" / "worktrees" / "wf-a"
        git("-C", self.primary, "worktree", "add", "-q", "--detach", self.wt)
        npm = self.tmp / "bin" / "npm"
        npm.parent.mkdir()
        npm.write_text(
            '#!/bin/sh\necho "$@" > npm-args\ncase "$*" in *build:wasm*) mkdir -p packages/decoder/wasm\n'
            "cd packages/decoder/wasm && echo js > texture2ddecoder.js && echo built > texture2ddecoder.wasm;; esac\n"
            "exit ${FAKE_NPM_EXIT:-0}\n"
        )
        npm.chmod(0o755)
        self.env["PATH"] = f"{npm.parent}{os.pathsep}{self.env['PATH']}"
        self.wasm = self.wt / "packages/decoder/wasm/texture2ddecoder.wasm"

    def git(self, *a):
        subprocess.run(["git", *map(str, a)], check=True, capture_output=True)

    def write_source(self, name, text):
        path = self.primary / "packages/decoder" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self):
        self.git("-C", self.primary, "add", "packages")
        self.git("-C", self.primary, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "c")

    def run_setup(self):
        return subprocess.run(["sh", str(SETUP)], cwd=self.wt, env=self.env, capture_output=True, text=True)

    def setup_lane(self):
        return self.run_setup().returncode

    def share(self):
        """Build and share the WASM from the primary checkout, as after a decoder change on main."""
        return subprocess.run(["sh", str(WASM), "share"], cwd=self.primary, env=self.env, capture_output=True, text=True)

    def test_installs_and_works_without_a_shared_wasm_build(self):
        self.assertEqual(self.setup_lane(), 0)
        self.assertTrue((self.wt / "npm-args").read_text().startswith("ci "))
        self.assertFalse(self.wasm.exists())

    def test_copies_the_shared_wasm_and_keeps_a_lane_build(self):
        self.assertEqual(self.share().returncode, 0)
        self.assertEqual(self.setup_lane(), 0)
        self.assertEqual(self.wasm.read_text(), "built\n")
        self.assertEqual(self.wasm.with_suffix(".js").read_text(), "js\n")
        self.wasm.write_text("the lane's")
        self.assertEqual(self.setup_lane(), 0)
        self.assertEqual(self.wasm.read_text(), "the lane's")

    def test_does_not_copy_a_wasm_built_from_other_sources(self):
        for name in ("texture2ddecoder/src/bcn.cpp", "wasm_bindings.cpp", "scripts/build-wasm.sh", "scripts/patch-glue.mjs"):
            with self.subTest(name):
                self.write_source(name, f"new {name}")
                self.commit()
                self.assertEqual(self.share().returncode, 0)
                r = self.run_setup()
                self.assertEqual(r.returncode, 0)
                self.assertIn("STALE", r.stdout)
                self.assertFalse(self.wasm.exists())
                self.git("-C", self.wt, "checkout", "-q", "--detach", "main")
                self.assertEqual(self.setup_lane(), 0)
                self.assertTrue(self.wasm.exists())
                self.wasm.unlink()

    def test_does_not_copy_a_wasm_without_a_stamp(self):
        self.share()
        (self.tmp / "unity-asset-reader-ref/decoder-wasm/sources.txt").unlink()
        self.assertIn("STALE", self.run_setup().stdout)
        self.assertFalse(self.wasm.exists())

    def test_shares_no_build_of_uncommitted_sources_or_that_failed(self):
        self.write_source("wasm_bindings.cpp", "uncommitted")
        r = self.share()
        self.assertEqual(r.returncode, 1)
        self.assertIn("wasm_bindings.cpp", r.stderr)
        self.write_source("wasm_bindings.cpp", "old")
        self.env["FAKE_NPM_EXIT"] = "7"
        self.assertEqual(self.share().returncode, 7)
        self.assertFalse((self.tmp / "unity-asset-reader-ref/decoder-wasm").exists())

    def test_a_failed_install_fails_the_setup(self):
        self.env["FAKE_NPM_EXIT"] = "7"
        self.assertEqual(self.setup_lane(), 7)


if __name__ == "__main__":
    unittest.main()
