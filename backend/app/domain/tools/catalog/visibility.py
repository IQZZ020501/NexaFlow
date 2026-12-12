"""Tool names reserved for runtime capabilities outside the selectable catalog."""

INTERACTIVE_SANDBOX_TOOLS = ("install_dependencies", "network_bash")

INTERNAL_BUILTIN_FUNCTION_NAMES = (
    "bash",
    "create_artifact",
    "inline_python",
    "install_skill_dependencies",
    *INTERACTIVE_SANDBOX_TOOLS,
)

MODEL_CONFIGURED_FUNCTION_NAMES = ("generate_image",)
