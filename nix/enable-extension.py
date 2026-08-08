import ast
import subprocess
import sys


def get_extensions(gsettings, setting):
    current = subprocess.check_output(
        [gsettings, "get", "org.gnome.shell", setting],
        text=True,
    ).strip()
    if current.startswith("@as "):
        current = current[4:]
    extensions = ast.literal_eval(current)
    if not isinstance(extensions, list) or not all(
        isinstance(extension, str) for extension in extensions
    ):
        raise ValueError(f"org.gnome.shell {setting} did not return a string array")
    return extensions


def set_extensions(gsettings, setting, extensions):
    subprocess.run(
        [gsettings, "set", "org.gnome.shell", setting, repr(extensions)],
        check=True,
    )


def enable_extension(gsettings, uuid):
    disabled = get_extensions(gsettings, "disabled-extensions")
    if uuid in disabled:
        set_extensions(
            gsettings,
            "disabled-extensions",
            [extension for extension in disabled if extension != uuid],
        )

    enabled = get_extensions(gsettings, "enabled-extensions")
    if uuid not in enabled:
        enabled.append(uuid)
        set_extensions(gsettings, "enabled-extensions", enabled)


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: enable-extension.py <gsettings> <uuid>")
    enable_extension(sys.argv[1], sys.argv[2])


if __name__ == "__main__":
    main()
