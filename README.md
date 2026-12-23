# ClassViz Extended

## Running the tool

### Requirements
- [Node.js](https://nodejs.org/) version 20.19 or newer, or 22.12 or newer (the current LTS version works). npm is installed together with Node.js.
- Git, or download the repository as a ZIP via *Code → Download ZIP*.

Check your version with:

```bash
node --version
```

### Install and start

```bash
git clone https://github.com/johanvandongen/design-smell-detector.git # or download ZIP
cd design-smell-detector
npm install      # only needed the first time
npm run dev
```

Open http://localhost:5173/ in your browser. Stop the server with `Ctrl+C`.

### Loading a graph
Click **Upload JSON** in the top menu and select a graph file (`.json`).

### Settings
The **Settings** button next to the info icon controls whether the refactoring suggestions and their scores are shown. The browser remembers these settings.