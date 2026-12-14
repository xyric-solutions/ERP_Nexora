<# Configures the approved SMTP recovery flow in the existing local DPAPI store.
   Run interactively; the SMTP password is read with concealed input, never as an argument.
   This script does not start services, send messages, or enable financial workers. #>
param(
 [Parameter(Mandatory=$true)][string]$SmtpServer,
 [ValidateRange(1,65535)][int]$SmtpPort=587,
 [Parameter(Mandatory=$true)][string]$SenderAddress,
 [Parameter(Mandatory=$true)][string]$PublicAppOrigin,
 [string]$SmtpUsername=''
)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$configurationPath=Join-Path $root 'tmp/login-recovery/runtime-configuration.clixml'
if(-not (Test-Path -LiteralPath $configurationPath)){throw 'The existing protected runtime store is required; no credentials were changed.'}
$origin=[Uri]$PublicAppOrigin
if(-not $origin.IsAbsoluteUri -or $origin.Scheme -ne 'https' -or $origin.UserInfo -or $origin.Query -or $origin.Fragment -or $origin.AbsolutePath -ne '/'){
 throw 'Use the trusted public HTTPS origin only, without a path, query or credentials.'
}
if($SmtpServer -match '[\s/\\@]' -or [Uri]::CheckHostName($SmtpServer) -eq 'Unknown'){throw 'Enter a valid SMTP server hostname.'}
if($SenderAddress -notmatch '^[^\s<>@",;:\\]+@[^\s<>@",;:\\]+\.[^\s<>@",;:\\]+$'){throw 'Enter a valid sender email address.'}
$configuration=Import-Clixml -LiteralPath $configurationPath
$password=$null
if($SmtpUsername){
 $password=Read-Host 'SMTP password/application password (concealed)' -AsSecureString
 if($password.Length -eq 0){throw 'An SMTP password is required for authenticated SMTP.'}
}
$evidenceDirectory=Join-Path $root 'tmp/password-recovery'
New-Item -ItemType Directory -Force -Path $evidenceDirectory | Out-Null
$backup=Join-Path $evidenceDirectory ('runtime-configuration-before-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffffffZ')+'.clixml')
Copy-Item -LiteralPath $configurationPath -Destination $backup
$configuration['SMTP_HOST']=$SmtpServer
$configuration['SMTP_PORT']=[string]$SmtpPort
$configuration['SMTP_FROM']=$SenderAddress
$configuration['SMTP_USER']=$SmtpUsername
$configuration['SMTP_PASSWORD']=if($password){$password}else{''}
$configuration['CREDENTIAL_EMAIL_PROVIDER']='smtp'
$configuration['CREDENTIAL_EMAIL_ENABLED']='true'
$configuration['PASSWORD_RECOVERY_ENABLED']='true'
$configuration['CREDENTIAL_EMAIL_ORIGIN']=$origin.GetLeftPart([UriPartial]::Authority)
$existingOrigins=$configuration['API_ALLOWED_ORIGINS']
if($existingOrigins -is [Security.SecureString]){
 $existingOrigins=[Management.Automation.PSCredential]::new('runtime',$existingOrigins).GetNetworkCredential().Password
}
$trustedOrigins=@(([string]$existingOrigins).Split(',') | ForEach-Object {$_.Trim()} | Where-Object {$_})
$configuration['API_ALLOWED_ORIGINS']=(@($trustedOrigins)+@($origin.GetLeftPart([UriPartial]::Authority)) | Select-Object -Unique) -join ','
if(-not $configuration['CREDENTIAL_EMAIL_ENCRYPTION_KEY']){
 $bytes=New-Object byte[] 32
 $generator=[Security.Cryptography.RandomNumberGenerator]::Create()
 try{$generator.GetBytes($bytes)}finally{$generator.Dispose()}
 $configuration['CREDENTIAL_EMAIL_ENCRYPTION_KEY']=ConvertTo-SecureString ([Convert]::ToBase64String($bytes)) -AsPlainText -Force
 [Array]::Clear($bytes,0,$bytes.Length)
}
$temporary=Join-Path $evidenceDirectory ('smtp-configuration-'+[Guid]::NewGuid().ToString('N')+'.clixml')
$configuration | Export-Clixml -LiteralPath $temporary
Move-Item -LiteralPath $temporary -Destination $configurationPath -Force
Write-Output 'Protected SMTP configuration saved. Apply the reviewed migrations, deploy the matched API/web/email worker, then verify delivery. No services were started.'
