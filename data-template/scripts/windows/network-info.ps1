# Shows IP configuration, gateway reachability, DNS and internet connectivity.
Get-NetIPConfiguration | Where-Object IPv4DefaultGateway | Format-List InterfaceAlias, IPv4Address, IPv4DefaultGateway, DNSServer
$gw = (Get-NetIPConfiguration | Where-Object IPv4DefaultGateway | Select-Object -First 1).IPv4DefaultGateway.NextHop
if ($gw) { "Gateway $gw reachable: $(Test-Connection $gw -Count 2 -Quiet)" }
"DNS (github.com): $((Resolve-DnsName github.com -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress)"
"Internet (443): $((Test-NetConnection github.com -Port 443 -WarningAction SilentlyContinue).TcpTestSucceeded)"
