@echo off
rem Launched by Chrome / Edge. Uses the project's venv Python.
"%~dp0..\..\.venv\Scripts\python.exe" -u "%~dp0log_saver_host.py" %*
