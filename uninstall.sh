#!/bin/bash
# Removes the Xtrakt helper. Your downloaded files are kept.
set -e
rm -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.xtrakt.helper.json"
rm -rf "$HOME/Library/Application Support/Xtrakt"
echo "Helper removed. Now remove Xtrakt in chrome://extensions."
