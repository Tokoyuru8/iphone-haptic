@echo off
chcp 65001 > nul
cd /d "%~dp0"
python phone_log_receiver.py
pause
