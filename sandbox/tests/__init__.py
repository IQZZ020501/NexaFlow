"""Sandbox regression suite, runnable through python -m sandbox.tests."""

from pathlib import Path


def load_tests(loader, _tests, _pattern):
    return loader.discover(
        start_dir=str(Path(__file__).parent),
        pattern="test_*.py",
        top_level_dir=str(Path(__file__).resolve().parents[2]),
    )
