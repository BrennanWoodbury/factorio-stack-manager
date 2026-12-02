# Save before restore

## Restore dialog

When restoring a save on a running server, show an unchecked **Save before restore** checkbox. Use the same option for restores from the Save library, Autosaves, or History. Below the checkbox, show “Save the current world to the Save library before restoring. This copy stays until you delete it.”

Start each confirmation unchecked. For a stopped server, omit the checkbox. The existing autosave retention choices apply independently.

## Capture and restore

When checked, capture the live world using the same mechanism as **Back up now**. Verify and publish the copy before stopping the running game to restore the selected save. If the capture fails, keep the game running and explain the failure. If the capture succeeds and the restore later fails, keep the copy available in the library.

## Retention approaches

Keep every requested capture as a distinct **Manual save** until the user deletes it. Scheduled backup rotation and autosave retention apply to their respective files. Repeated restores to the same target each get a fresh copy.

We considered keeping only the last pre-restore copy per server. After several restores, that would discard the copy that could take the player back to the world they started from.

## Finding a copy

Give the save a label such as **Before restoring autosave #10** and show its capture time. Use a unique identity for each copy, even when two captures have the same display label. Provide the existing **Download**, **Restore**, and **Delete** actions. Link to the capture from its restore event in History. After deletion, the event can still show that a capture was made and deleted.
