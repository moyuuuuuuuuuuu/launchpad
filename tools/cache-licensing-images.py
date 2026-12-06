#!/usr/bin/env python3
"""Cache verified public Docker images without a local Docker daemon or private credentials."""
import concurrent.futures
import base64
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile
import urllib.request


class PublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None:
            redirected.remove_header('Authorization')
        return redirected


opener = urllib.request.build_opener(PublicRedirect())


def digest_file(filename):
    result = hashlib.sha256()
    with open(filename, 'rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(block)
    return 'sha256:' + result.hexdigest()


def cache_image(name, locked, destination):
    repository = locked['repository']
    if repository not in ('library/node', 'library/nginx'):
        raise ValueError('Unexpected official repository')
    directory = destination / name
    directory.mkdir(mode=0o700)
    with opener.open('https://auth.docker.io/token?service=registry.docker.io&scope=repository:' + repository + ':pull', timeout=30) as response:
        token = json.load(response)['token']

    def download(kind, digest, target):
        if not digest.startswith('sha256:') or len(digest) != 71:
            raise ValueError('Invalid locked digest')
        request = urllib.request.Request('https://registry-1.docker.io/v2/' + repository + '/' + kind + '/' + digest,
            headers={'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'})
        with opener.open(request, timeout=40) as response, open(target, 'xb') as output:
            for block in iter(lambda: response.read(1024 * 1024), b''):
                output.write(block)
        if digest_file(target) != digest:
            raise ValueError('Official content digest mismatch')

    index_file = directory / 'index.json'
    download('manifests', locked['digest'], index_file)
    index = json.loads(index_file.read_text())
    platforms = [value for value in index['manifests'] if value.get('platform', {}).get('os') == 'linux' and value.get('platform', {}).get('architecture') == 'amd64']
    if len(platforms) != 1:
        raise ValueError('Expected one linux/amd64 manifest')
    manifest_file = directory / 'platform.json'
    download('manifests', platforms[0]['digest'], manifest_file)
    manifest = json.loads(manifest_file.read_text())
    config_digest = manifest['config']['digest']
    config_file = directory / (config_digest.split(':')[1] + '.json')
    download('blobs', config_digest, config_file)
    config = json.loads(config_file.read_text())
    layers = manifest['layers']
    if config['architecture'] != 'amd64' or config['os'] != 'linux' or len(layers) != len(config['rootfs']['diff_ids']):
        raise ValueError('Image configuration mismatch')

    def layer(index_and_layer):
        position, description = index_and_layer
        if description.get('mediaType') not in ('application/vnd.oci.image.layer.v1.tar+gzip', 'application/vnd.docker.image.rootfs.diff.tar.gzip'):
            raise ValueError('Unsupported official layer compression')
        compressed = directory / ('layer-' + str(position) + '.gz')
        target = directory / ('layer-' + str(position) + '.tar')
        download('blobs', description['digest'], compressed)
        if compressed.stat().st_size != description['size']:
            raise ValueError('Layer size mismatch')
        with gzip.open(compressed, 'rb') as source, open(target, 'xb') as output:
            for block in iter(lambda: source.read(1024 * 1024), b''):
                output.write(block)
        if digest_file(target) != config['rootfs']['diff_ids'][position]:
            raise ValueError('Uncompressed image layer mismatch')
        print(name + ' layer ' + str(position + 1) + ' verified', flush=True)
        return target

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        layer_files = list(pool.map(layer, enumerate(layers)))
    tag = 'launchpad-verified-' + name + ':' + config_digest.split(':')[1]
    archive = destination / (name + '.tar.gz')
    archive_manifest = json.dumps([{'Config': config_file.name, 'RepoTags': [tag], 'Layers': [str(i) + '/layer.tar' for i in range(len(layers))]}]).encode()
    with tarfile.open(archive, 'w:gz', compresslevel=3) as output:
        output.add(config_file, arcname=config_file.name, recursive=False)
        for position, filename in enumerate(layer_files):
            output.add(filename, arcname=str(position) + '/layer.tar', recursive=False)
        metadata = tarfile.TarInfo('manifest.json')
        metadata.size, metadata.mode = len(archive_manifest), 0o644
        output.addfile(metadata, io.BytesIO(archive_manifest))
    return {'repository': repository, 'indexDigest': locked['digest'], 'platformDigest': platforms[0]['digest'], 'configDigest': config_digest,
        'tag': tag, 'archive': archive.name, 'archiveSha256': digest_file(archive), 'bytes': archive.stat().st_size,
        'proof': {'index': base64.b64encode(index_file.read_bytes()).decode(), 'platform': base64.b64encode(manifest_file.read_bytes()).decode(), 'config': base64.b64encode(config_file.read_bytes()).decode()}}


def main():
    os.umask(0o077)
    destination = Path(sys.argv[1]).resolve()
    destination.mkdir(mode=0o700)
    runtime = json.loads((Path(__file__).resolve().parent.parent / 'deploy/licensing/runtime.json').read_text())
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        tasks = {name: pool.submit(cache_image, name, locked, destination) for name, locked in runtime['images'].items()}
        images = {name: task.result() for name, task in tasks.items()}
    report = {'schema': 1, 'platform': 'linux/amd64', 'images': images}
    with open(destination / 'images.json', 'x') as output:
        json.dump(report, output, indent=2)
    print(json.dumps(report), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Official image cache incomplete; existing artifacts preserved (' + type(error).__name__ + ').', file=sys.stderr)
        sys.exit(1)
