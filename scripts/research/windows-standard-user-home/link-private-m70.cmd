@echo off
setlocal
if not defined CHVM_TEST_VCVARS exit /b 1
if not defined CHVM_TEST_SLOT exit /b 1
call "%CHVM_TEST_VCVARS%" >nul
if errorlevel 1 exit /b 1
pushd "%CHVM_TEST_SLOT%\private-link"
if errorlevel 1 exit /b 1
rem Ordinary entry, no research defines. Only compiler and static resource reader run.
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /guard:cf /Fom70-entry.obj /Fechvm-storage-win32-x64.exe "%~dp0..\..\windows-m70-native\entry.cpp" advapi32.lib bcrypt.lib userenv.lib shell32.lib ole32.lib uuid.lib /link /MACHINE:X64 /GUARD:CF /DYNAMICBASE /NXCOMPAT /DEPENDENTLOADFLAG:0x800 /MANIFEST:EMBED /MANIFESTUAC:"level='asInvoker' uiAccess='false'"
if errorlevel 1 goto fail
mt.exe /nologo "-inputresource:chvm-storage-win32-x64.exe;#1" "-out:m70-embedded.manifest"
if errorlevel 1 goto fail
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /guard:cf /Fom70-fixed-unsigned-wintrust.obj /Fem70-fixed-unsigned-wintrust.exe "%~dp0fixed-unsigned-wintrust.cpp" wintrust.lib imagehlp.lib shell32.lib ole32.lib uuid.lib /link /MACHINE:X64 /GUARD:CF /DYNAMICBASE /NXCOMPAT /DEPENDENTLOADFLAG:0x800 /MANIFEST:EMBED /MANIFESTUAC:"level='asInvoker' uiAccess='false'"
if errorlevel 1 goto fail
popd
exit /b 0
:fail
popd
exit /b 1
