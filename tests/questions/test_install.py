"""install.sh with PATH shims: no real package manager, sudo or pip is ever run, and HOME is a temp folder."""
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

from _load import TOOLS

SCRIPT = os.path.join(TOOLS, "install.sh")
TOOLS_NEEDED = ["bash", "env", "id", "dirname", "install", "sed", "mkdir", "rm", "chmod", "cat", "tail"]
REAL_PY = sys.executable

PY_NO_QT = f"""#!/bin/sh
case "$*" in *PyQt5*) echo "ModuleNotFoundError: No module named 'PyQt5'" >&2; exit 1 ;; esac
exec {REAL_PY} "$@"
"""
PY_WITH_QT = f"""#!/bin/sh
case "$*" in *PyQt5*) echo "5.15.10 5.15.13 ok"; exit 0 ;; esac
exec {REAL_PY} "$@"
"""
LOGGER = """#!/bin/sh
echo "${0##*/} $*" >> "$SHIM_LOG"
exit 0
"""


@unittest.skipUnless(shutil.which("bash") and sys.platform != "win32", "bash on Linux or macOS")
class InstallTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="nq-inst-")
        self.addCleanup(shutil.rmtree, self.dir)
        self.home = os.path.join(self.dir, "home")
        self.shims = os.path.join(self.dir, "shims")
        os.makedirs(self.home)
        os.makedirs(self.shims)
        self.log = os.path.join(self.dir, "shim.log")
        for t in TOOLS_NEEDED:
            os.symlink(shutil.which(t), os.path.join(self.shims, t))

    def shim(self, name, body):
        p = os.path.join(self.shims, name)
        with open(p, "w") as f:
            f.write(body)
        os.chmod(p, 0o755)

    def run_sh(self, *args, stdin=""):
        env = {"PATH": self.shims, "HOME": self.home, "SHIM_LOG": self.log, "LANG": "C.UTF-8"}
        return subprocess.run(["bash", SCRIPT, *args], input=stdin, capture_output=True, text=True, env=env,
                              timeout=60)

    def logged(self):
        if not os.path.exists(self.log):
            return []
        with open(self.log) as f:
            return f.read().splitlines()

    def test_syntax(self):
        self.assertEqual(subprocess.run(["bash", "-n", SCRIPT]).returncode, 0)

    def test_check_reports_missing_pyqt_and_runs_nothing(self):
        self.shim("python3", PY_NO_QT)
        self.shim("apt-get", LOGGER)
        self.shim("sudo", LOGGER)
        r = self.run_sh("--check", stdin="n\n")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertRegex(r.stdout, r"Python 3\.9\+\s+found 3\.")
        self.assertRegex(r.stdout, r"PyQt5 5\.15 \(Qt 5\.14\+\)\s+missing")
        self.assertIn("sudo apt-get install -y python3 python3-pyqt5", r.stdout)
        self.assertEqual(self.logged(), [])
        self.assertEqual(os.listdir(self.home), [])

    def test_check_names_the_command_per_distribution(self):
        self.shim("python3", PY_NO_QT)
        for pm, cmd in (("dnf", "sudo dnf install -y python3 python3-qt5"),
                        ("pacman", "sudo pacman -S --needed python python-pyqt5"),
                        ("zypper", "sudo zypper install python3 python3-qt5")):
            for other in ("dnf", "pacman", "zypper"):
                p = os.path.join(self.shims, other)
                if os.path.exists(p):
                    os.remove(p)
            self.shim(pm, LOGGER)
            r = self.run_sh("--check")
            self.assertIn(cmd, r.stdout, pm)

    def test_install_declined_runs_nothing(self):
        self.shim("python3", PY_NO_QT)
        self.shim("apt-get", LOGGER)
        self.shim("sudo", LOGGER)
        r = self.run_sh(stdin="n\nn\n")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("Install these now? [y/N]", r.stdout)
        self.assertIn("  sudo apt-get install -y python3 python3-pyqt5", r.stdout)
        self.assertIn("Create it now? [y/N]", r.stdout)
        self.assertEqual(self.logged(), [])
        self.assertFalse(os.path.exists(os.path.join(self.home, ".local")))

    def test_install_accepted_runs_the_exact_command(self):
        self.shim("python3", PY_NO_QT)
        self.shim("apt-get", LOGGER)
        self.shim("sudo", LOGGER)
        r = self.run_sh(stdin="y\n")
        self.assertEqual(self.logged(), ["sudo apt-get install -y python3 python3-pyqt5"])
        self.assertEqual(r.returncode, 1, "the fake install leaves PyQt5 missing, so the script stops")
        self.assertIn("PyQt5 still cannot be imported", r.stderr)

    def test_no_package_manager(self):
        self.shim("python3", PY_NO_QT)
        r = self.run_sh(stdin="y\n")
        self.assertEqual(r.returncode, 1)
        self.assertIn("No known package manager", r.stdout)
        self.assertIn("tools/questions/README.md", r.stdout)

    def test_install_twice_then_uninstall(self):
        self.shim("python3", PY_WITH_QT)
        for _ in range(2):
            r = self.run_sh()
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        exe = os.path.join(self.home, ".local", "bin", "nestor-questions")
        desk = os.path.join(self.home, ".local", "share", "applications", "nestor-questions.desktop")
        self.assertEqual(stat.S_IMODE(os.stat(exe).st_mode), 0o755)
        with open(exe) as f:
            self.assertEqual(f.readline(), "#!/usr/bin/env python3\n")
        with open(desk) as f:
            text = f.read()
        self.assertIn(f"Exec={exe}\n", text)
        self.assertIn(f"TryExec={exe}\n", text)
        self.assertIn("is not on your PATH", r.stdout)
        cfg = os.path.join(self.home, ".config", "nestor-questions")
        os.makedirs(cfg)
        r = self.run_sh("--uninstall")
        self.assertEqual(r.returncode, 0)
        self.assertFalse(os.path.exists(exe) or os.path.exists(desk))
        self.assertTrue(os.path.isdir(cfg))
        r = self.run_sh("--uninstall", "--purge")
        self.assertFalse(os.path.exists(cfg))

    def test_venv_interpreter_goes_into_the_shebang(self):
        self.shim("python3", PY_NO_QT)
        venv_bin = os.path.join(self.home, ".local", "share", "nestor-questions", "venv", "bin")
        os.makedirs(venv_bin)
        with open(os.path.join(venv_bin, "python"), "w") as f:
            f.write(PY_WITH_QT)
        os.chmod(os.path.join(venv_bin, "python"), 0o755)
        r = self.run_sh()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        with open(os.path.join(self.home, ".local", "bin", "nestor-questions")) as f:
            self.assertEqual(f.readline(), f"#!{venv_bin}/python\n")


if __name__ == "__main__":
    unittest.main()
