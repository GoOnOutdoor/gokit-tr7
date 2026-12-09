# Instalador para Windows (PowerShell 5.1, o que vem no Windows 10 e 11).
#
#   powershell -ExecutionPolicy Bypass -File instalar.ps1 [flags do npm run instalar]
#
# Instala o Git e o Node pelo winget se faltarem, recarrega o PATH nesta mesma execucao e
# roda `npm run instalar` com os mesmos argumentos. A ultima linha da saida e a do instalador
# (pronto_para_usar: true ou false). Este arquivo so tem caracteres ASCII de proposito: o
# PowerShell 5.1 le arquivo sem BOM na pagina de codigo do Windows e estragaria os acentos.

$ErrorActionPreference = 'Stop'
try {
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
    # sem console anexado (alguns agentes): segue com a codificacao padrao
}
Set-Location -LiteralPath $PSScriptRoot

$ROTULO_CORRECAO = 'corre' + [char]0x00E7 + [char]0x00E3 + 'o'

function RecarregarPath {
    $partes = @($env:Path -split ';') +
        @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';') +
        @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';')
    $env:Path = ($partes | Where-Object { $_ } | Select-Object -Unique) -join ';'
}

function Falhar($problema, $correcao) {
    Write-Host 'proximo_passo: corrija o problema abaixo e rode de novo o instalar.ps1.'
    Write-Host "pronto_para_usar: false | problema: ${problema} | ${ROTULO_CORRECAO}: ${correcao}"
    exit 1
}

function InstalarComWinget($id, $nome, $versao) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Falhar "este Windows nao tem o winget, que instala ${nome}" "abra a Microsoft Store, instale o 'Instalador de Aplicativo' (App Installer) e rode o instalar.ps1 de novo"
    }
    Write-Host "Instalando ${nome} pelo winget. Se o Windows pedir permissao, clique em Sim."
    $argumentos = @('install', '--id', $id, '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements')
    if ($versao) { $argumentos += @('--version', $versao) }
    & winget @argumentos | Out-Host
    return $LASTEXITCODE
}

function VersaoDoNode {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $null }
    try { return ((& node -p 'process.versions.node') | Out-String).Trim() } catch { return $null }
}

# Mesma regra do instalador em Node: do 22.3 ate o 24.
function NodeServe($versao) {
    if (-not $versao) { return $false }
    $partes = $versao.Split('.')
    $maior = [int]$partes[0]
    $menor = [int]$partes[1]
    return (($maior -eq 22 -and $menor -ge 3) -or ($maior -gt 22 -and $maior -lt 25))
}

RecarregarPath

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    $codigo = InstalarComWinget 'Git.Git' 'o Git' $null
    RecarregarPath
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Falhar "o Git nao foi instalado (o winget saiu com o codigo ${codigo})" 'rode no PowerShell: winget install --id Git.Git -e --source winget, clique em Sim se o Windows pedir permissao, e rode o instalar.ps1 de novo'
    }
}
Write-Host '[ok] Git'

if (-not (NodeServe (VersaoDoNode))) {
    $codigo = InstalarComWinget 'OpenJS.NodeJS.LTS' 'o Node 22 LTS' '22.12.0'
    RecarregarPath
    if (-not (NodeServe (VersaoDoNode))) {
        $codigo = InstalarComWinget 'OpenJS.NodeJS.LTS' 'o Node LTS' $null
        RecarregarPath
    }
    $versao = VersaoDoNode
    if (-not (NodeServe $versao)) {
        if ($versao) { $achado = "o Node ${versao} nao serve" } else { $achado = 'o Node nao foi instalado' }
        Falhar "${achado} (precisa do 22.3 ate o 24; o winget saiu com o codigo ${codigo})" 'desinstale o Node antigo em Configuracoes > Aplicativos, instale o Node 22 LTS (winget install OpenJS.NodeJS.LTS --version 22.12.0) e rode o instalar.ps1 de novo'
    }
}
Write-Host "[ok] Node $(VersaoDoNode)"

# Senha e codigo vao por variavel de ambiente: o npm.cmd passa pelo cmd.exe, que quebra o argumento
# se a senha tiver & | ^ % < ou >.
$repasse = @()
foreach ($argumento in $args) {
    if ($argumento -like '--treinus-senha=*') {
        $env:TREINUS_PASSWORD = $argumento.Substring('--treinus-senha='.Length)
    } elseif ($argumento -like '--magmafit-codigo=*') {
        $env:MAGMAFIT_CODIGO = $argumento.Substring('--magmafit-codigo='.Length)
    } else {
        $repasse += $argumento
    }
}

if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Falhar 'o npm nao foi encontrado depois de instalar o Node' 'feche e abra o PowerShell (ou o app do agente) e rode o instalar.ps1 de novo'
}
$ErrorActionPreference = 'Continue'
& npm.cmd run instalar -- @repasse
exit $LASTEXITCODE
