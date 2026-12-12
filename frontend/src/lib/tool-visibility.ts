/** Capabilities configured outside the regular Tool catalogs. */
export function isRegularTool(functionName: string) {
  return (
    functionName !== "generate_image" &&
    functionName !== "bash" &&
    functionName !== "network_bash" &&
    functionName !== "install_dependencies" &&
    functionName !== "install_skill_dependencies"
  )
}
