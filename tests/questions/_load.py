"""Loads tools/questions/nestor-questions.py and migrate.py as modules (the viewer's file name has a hyphen)."""
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
TOOLS = os.path.join(ROOT, "tools", "questions")
FIXTURES = os.path.join(HERE, "fixtures")


def _load(name, file):
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, os.path.join(TOOLS, file))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def viewer():
    return _load("nestor_questions", "nestor-questions.py")


def migrate():
    return _load("nestor_questions_migrate", "migrate.py")


def fixture(name):
    with open(os.path.join(FIXTURES, name), "rb") as f:
        return f.read()
