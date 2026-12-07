# Clears the DNS cache and renews the network lease (fixes many "can't reach site" issues).
Clear-DnsClientCache
ipconfig /renew | Out-Null
"DNS cache cleared and IP lease renewed."
Get-NetIPConfiguration | Where-Object IPv4DefaultGateway | Format-List InterfaceAlias, IPv4Address, IPv4DefaultGateway, DNSServer
