#!/bin/bash
# Removes Xtrakt and its tools. Your downloaded files are kept.
set -e
rm -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.xtrakt.helper.json"
rm -rf "$HOME/Library/Application Support/Xtrakt"
echo "Xtrakt's files are removed. Now remove Xtrakt in chrome://extensions."
