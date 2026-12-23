async function connectAgent() {
    const username = document.getElementById('uname').value;
    const address = document.getElementById('ip').value;

    var res = await tryToConnect(address, 5123);

    if (res.success) {
        createMultiConnection(address, username, () => {
            console.log("Joining game...");
        }, (e) => {
            console.error(e);
        });
    }
    else {
        console.error(res);
    }

}