const browser = {
  title: "Browser",
  subtitle: "Browse any address and launch local apps.",
  views: {
    web: "Web",
    apps: "Apps",
  },
  tabs: {
    new: "New tab",
    close: "Close tab",
    empty: "No tabs open",
    untitled: "New tab",
  },
  address: {
    placeholder: "Enter an address",
    navigate: "Go",
    invalid: "That address cannot be opened.",
    blocked: "This app blocks that address.",
  },
  blank: {
    title: "Start browsing",
    hint: "Type an address above, or pick a bookmark below.",
    addBookmark: "Add bookmark",
  },
  bookmark: {
    title: "Bookmark",
    url: "Address",
    label: "Name",
    save: "Save",
    cancel: "Cancel",
    delete: "Delete bookmark",
    deleteConfirm:
      "Remove this bookmark? Sidebar entries that point to it are kept and reappear if it is added back.",
    added: "Bookmark added",
    updated: "Bookmark updated",
  },
  apps: {
    title: "Local apps",
    add: "Add app",
    search: "Search apps",
    empty: "No local apps yet.",
    missing: "This path no longer exists.",
    launch: "Open",
    launchFailed: "The app could not be started.",
    edit: "Edit",
    delete: "Delete app",
    deleteConfirm: "Remove this app from the list?",
    label: "Name",
    path: "Path",
    args: "Arguments",
    workdir: "Working directory",
    choose: "Choose file",
  },
  clear: {
    action: "Clear browsing data",
    title: "Clear browsing data?",
    description:
      "Cookies, site storage and the cache are cleared for every browser tab. The request takes effect after the app restarts.",
    confirm: "Request clear",
    requested: "Clear requested. Restart the app to finish.",
  },
  error: {
    notFound: "That item no longer exists.",
    invalidInput: "That input is not valid.",
    blockedNavigation: "This address is not allowed here.",
    unsupportedVersion: "This file was written by a newer version.",
    appMissing: "The app file no longer exists.",
    spawnFailed: "The app could not be started.",
    webviewUnavailable: "The page could not be opened.",
    internal: "Something went wrong.",
  },
};

export default browser;
