# Publishes the next version. Run from anywhere.
Set-Location $PSScriptRoot
function Check($what) { if ($LASTEXITCODE -ne 0) { Write-Host "STOPPED: $what failed." -ForegroundColor Red; exit 1 } }
git pull --ff-only; Check "git pull"
npm version patch --no-git-tag-version | Out-Null; Check "version bump"
$v = "v" + (Get-Content package.json -Raw | ConvertFrom-Json).version
git add -A; Check "git add"
git commit -q -m "Release $v"; Check "git commit"
git push origin main; Check "git push"
git tag $v; Check "git tag"
git push origin $v; Check "pushing the tag"
Write-Host "Building $v. Watch the Actions tab; it takes about 5 minutes." -ForegroundColor Green
Start-Process "https://github.com/muhumuza684/SCHOOLWAYLITE-BRYTMA-AND-KP-OFFLINE/actions"