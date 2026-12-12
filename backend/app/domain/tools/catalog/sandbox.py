"""Interactive-only sandbox tools, with separate identities from ordinary bash."""

from dataclasses import replace

from app.domain.tools.catalog.service import (
    build_shell_tool,
    build_skill_dependency_installer_tool,
    canonical_definition_hash,
    stable_catalog_id,
)


def _interactive_tool(workspace_id, name, title, description, schema):
    tool, version, policy = build_skill_dependency_installer_tool(workspace_id)
    tool_id = stable_catalog_id(f"tool:{workspace_id}:builtin:{name}")
    spec = {"builtin": name}
    digest = canonical_definition_hash({
        "name": name,
        "description": description,
        "input_schema": schema,
        "output_schema": None,
        "execution_spec": spec,
    })
    version_id = stable_catalog_id(f"version:{tool_id}:{digest}")
    return (
        replace(tool, id=tool_id, stable_key=name, function_name=name, current_version_id=version_id),
        replace(
            version, id=version_id, tool_id=tool_id, display_name=title, description=description,
            input_schema=schema, execution_spec=spec, definition_hash=digest,
        ),
        replace(
            policy, id=stable_catalog_id(f"policy:{tool_id}"), tool_id=tool_id,
            tool_version_id=version_id, definition_hash=digest, workflow_callable=False,
        ),
    )


def build_dependency_installer_tool(workspace_id):
    _, version, _ = build_skill_dependency_installer_tool(workspace_id)
    schema = version.input_schema
    del schema["properties"]["version_id"]
    schema["required"].remove("version_id")
    return _interactive_tool(
        workspace_id, "install_dependencies", "Install command dependencies",
        "Install exact Python wheels (name==version) or npm packages (name@version) "
        "for bash in this private Run. Requires explicit approval each time. "
        "No URLs, scripts, source builds or external projects. Retry with bash afterwards.",
        schema,
    )


def build_network_shell_tool(workspace_id):
    _, shell, _ = build_shell_tool(workspace_id)
    schema = shell.input_schema
    schema["properties"]["domains"] = {
        "type": "array", "items": {"type": "string", "minLength": 3, "maxLength": 253},
        "minItems": 1, "maxItems": 8, "uniqueItems": True,
    }
    schema["required"].append("domains")
    return _interactive_tool(
        workspace_id, "network_bash", "Network command",
        "Run one bash command with temporary network access to the listed exact public "
        "domains, subject to deployment policy and per-call approval. Only request domains "
        "needed for the user's task. No IPs, wildcards, private hosts or credentials. "
        "Prefer install_dependencies for packages and offline bash for local work.",
        schema,
    )
