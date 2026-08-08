import importlib.util
import pathlib
import unittest
from unittest import mock


SCRIPT = pathlib.Path(__file__).parents[1] / "nix" / "enable-extension.py"
SPEC = importlib.util.spec_from_file_location("enable_extension", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class EnableExtensionTests(unittest.TestCase):
    def test_removes_disabled_override_before_enabling(self):
        uuid = "model-usage-status@sblevins.dev"
        with mock.patch.object(MODULE.subprocess, "check_output") as check_output:
            with mock.patch.object(MODULE.subprocess, "run") as run:
                check_output.side_effect = [
                    f"['other@example.com', '{uuid}']",
                    "['other@example.com']",
                ]

                MODULE.enable_extension("/bin/gsettings", uuid)

        self.assertEqual(
            [call.args[0][3] for call in run.call_args_list],
            ["disabled-extensions", "enabled-extensions"],
        )
        self.assertEqual(
            run.call_args_list[0].args[0][4],
            "['other@example.com']",
        )
        self.assertEqual(
            run.call_args_list[1].args[0][4],
            f"['other@example.com', '{uuid}']",
        )

    def test_leaves_already_enabled_state_unchanged(self):
        uuid = "model-usage-status@sblevins.dev"
        with mock.patch.object(MODULE.subprocess, "check_output") as check_output:
            with mock.patch.object(MODULE.subprocess, "run") as run:
                check_output.side_effect = ["@as []", f"['{uuid}']"]

                MODULE.enable_extension("/bin/gsettings", uuid)

        run.assert_not_called()

    def test_rejects_non_array_gsettings_output(self):
        with mock.patch.object(MODULE.subprocess, "check_output", return_value="'invalid'"):
            with self.assertRaisesRegex(ValueError, "string array"):
                MODULE.get_extensions("/bin/gsettings", "enabled-extensions")


if __name__ == "__main__":
    unittest.main()
