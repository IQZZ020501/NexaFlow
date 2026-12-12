# Sourced once by the guest's unprivileged non-interactive Bash.
unset BASH_ENV
declare -A _nexa_pids=()
declare -A _nexa_logs=()

nexaflow-process() {
    local action=${1-} name=${2-} pid log rc=0
    if [[ ! $name =~ ^[a-zA-Z0-9_-]{1,48}$ ]]; then
        echo "Usage: nexaflow-process start|status|logs|wait|stop NAME [COMMAND ...]" >&2
        return 2
    fi
    pid=${_nexa_pids[$name]-}
    if [[ $action == start ]]; then
        if [[ -n $pid || $# -lt 3 ]]; then
            echo "Choose an unused name and provide a command." >&2
            return 2
        fi
        shift 2
        if [[ -z $(trap -p EXIT) ]]; then
            trap 'if (( ${#_nexa_logs[@]} )); then rm -f -- "${_nexa_logs[@]}"; fi' EXIT
        fi
        log=$(mktemp "$HOME/.process.XXXXXXXX") || return 1
        _nexa_logs[$name]=$log
        setsid -- "$@" </dev/null >"$log" 2>&1 &
        _nexa_pids[$name]=$!
        printf '%s %s\n' "$name" "$!"
        return 0
    fi
    if [[ -z $pid ]]; then
        echo "Unknown job in this command: $name" >&2
        return 2
    fi
    log=${_nexa_logs[$name]}
    case "$action" in
        status)
            if kill -0 "$pid" 2>/dev/null; then
                printf '%s running %s\n' "$name" "$pid"
            else
                printf '%s exited\n' "$name"
            fi
            return 0 ;;
        logs)
            tail -c 30720 -- "$log"
            return $? ;;
        stop)
            kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
            for _ in {1..10}; do
                kill -0 -- "-$pid" 2>/dev/null || break
                sleep 0.1
            done
            kill -KILL -- "-$pid" 2>/dev/null || true
            wait "$pid" 2>/dev/null || true ;;
        wait)
            wait "$pid" || rc=$? ;;
        *)
            echo "Unknown job action: $action" >&2
            return 2 ;;
    esac
    tail -c 30720 -- "$log"
    rm -f -- "$log"
    unset '_nexa_pids[$name]' '_nexa_logs[$name]'
    return "$rc"
}
