<p align="center"><img src="docs/icon.png" width="120" alt="Schoolway icon"></p>
<h1 align="center">Schoolway</h1>
<p align="center">School fees, marks, report cards and records. Works offline. Backs itself up.</p>
<p align="center"><a href="https://github.com/muhumuza684/SCHOOLWAYLITE-BRYTMA-AND-KP-OFFLINE/releases/latest/download/Schoolway-Setup.exe"><b>Download Schoolway for Windows (installer .exe)</b></a></p>
<p align="center">More info: <a href="https://muhumuza684.github.io/SCHOOLWAYLITE-BRYTMA-AND-KP-OFFLINE/">landing page</a>. Do not use "Code > Download ZIP" or "Source code (zip)": those are for developers, not the installer.</p>

# Schoolway Desktop

Electron desktop version of the Schoolway Admin Portal.

## Run it on your computer
```
npm install
npm start
```
Data is stored in a SQLite database (`%APPDATA%\Schoolway\schoolway.db` on Windows). Old data from the earlier JSON version is upgraded automatically on first start. Automatic backups go to `Documents\Schoolway Backups`.

## Publish a downloadable version (GitHub Actions)
1. Create a **public** GitHub repository and push this folder to it.
2. In GitHub: *Settings -> Actions -> General -> Workflow permissions* -> choose **Read and write permissions**.
3. Release:
   ```
   # change "version" in package.json first, e.g. 0.1.0
   git tag v0.1.0
   git push origin v0.1.0
   ```
   The tag must match the version in package.json. The workflow builds on a Windows runner and attaches these files to a GitHub Release:
   - `Schoolway-Setup.exe`  (installer, auto-updates)
   - `Schoolway-Portable.exe` (no install, e.g. for a flash drive)
   - `latest.yml` + blockmap (used by the auto-updater, do not delete)
4. Share this permanent link (always points at the newest version):
   `https://github.com/muhumuza684/SCHOOLWAYLITE-BRYTMA-AND-KP-OFFLINE/releases/latest/download/Schoolway-Setup.exe`

## Windows warning "Windows protected your PC"
Unsigned installers trigger SmartScreen. Users click **More info -> Run anyway**. A code-signing certificate removes this (see docs/PLAN.md).

## Contact
muhumuzabright26@gmail.com, peterkirabira209@gmail.com

## PIN security
- A new PIN is shown on the Access PINs page (for printing slips) only until that person signs in for the first time. After that only a one-way hash is stored (scrypt), so backups and the database file never contain readable PINs.
- 5 wrong tries lock an account for 5 minutes (10 or more: 30 minutes). A new PIN from the office clears the lock.
