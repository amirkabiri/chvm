@echo off
setlocal
if not defined CHVM_IMAGE_VCVARS exit /b 1
if not defined CHVM_IMAGE_BUILD exit /b 1
if not defined CHVM_IMAGE_FIXTURE exit /b 1
call "%CHVM_IMAGE_VCVARS%" >nul
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /Fo"%CHVM_IMAGE_BUILD%\observer.obj" /Fe"%CHVM_IMAGE_BUILD%\observer.exe" "%~dp0observer.cpp" advapi32.lib bcrypt.lib shell32.lib ole32.lib uuid.lib
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /DCHVM_MATCHED /Fo"%CHVM_IMAGE_BUILD%\admitted.obj" /Fe"%CHVM_IMAGE_FIXTURE%\admitted.exe" "%~dp0inert.cpp"
if errorlevel 1 exit /b 1
cl.exe /nologo /std:c++20 /EHsc /W4 /WX /MT /Fo"%CHVM_IMAGE_BUILD%\alternate.obj" /Fe"%CHVM_IMAGE_FIXTURE%\alternate.exe" "%~dp0inert.cpp"
exit /b %errorlevel%
