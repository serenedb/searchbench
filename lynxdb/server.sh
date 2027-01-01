# A stale PID file must not let ./stop signal an unrelated process.
server_pid() {
    local pid
    [[ -s server.pid ]] || return 1
    read -r pid < server.pid
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    [[ $(ps -ww -p "$pid" -o command=) == "$PWD/lynxdb server "* ]] || return 1
    echo "$pid"
}
